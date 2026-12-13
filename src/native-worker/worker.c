/* Conversion-time tools store source as an editable Unity TextAsset. This small
 * in-process host executes pure compute Workers. No JS filesystem, process,
 * network, CLR or browser APIs are installed. */
#include <windows.h>
#include <stdint.h>
#include <stdlib.h>
#include <string.h>
#include <stdio.h>
#include "quickjs.h"

typedef struct {
    JSRuntime *runtime;
    JSContext *context;
    JSValue result;
    ULONGLONG deadline;
    char error[1536];
} worker;
#define API __declspec(dllexport)
static int interrupt(JSContext *ctx, void *opaque) {
    (void)ctx;
    return GetTickCount64() >= ((worker *)opaque)->deadline;
}
static int save_error(worker *w, const char *phase) {
    JSValue ex = JS_GetException(w->context);
    const char *msg = JS_ToCString(w->context, ex);
    snprintf(w->error, sizeof(w->error), "%s: %s", phase, msg ? msg : "unknown error");
    if (msg) JS_FreeCString(w->context, msg);
    JS_FreeValue(w->context, ex);
    return 0;
}
static int evaluate(worker *w,const char *code,const char *file,int mode){
    JSValue val=JS_Eval(w->context, code, strlen(code), file, mode);
    if(JS_IsException(val))return save_error(w,file);
    JS_FreeValue(w->context,val);
    return 1;
}
static JSValue posted(JSContext *ctx,JSValueConst self,int argc,JSValueConst *argv){
    worker *w=(worker *)JS_GetContextOpaque(ctx);
    if(argc>0){JS_FreeValue(ctx,w->result);w->result=JS_DupValue(ctx,argv[0]);}
    return JS_UNDEFINED;
}
API worker *sw_create(void){
    worker *w=(worker *)calloc(1,sizeof(worker));if(!w)return NULL;
    w->runtime=JS_NewRuntime();if(!w->runtime){free(w);return NULL;}
    JS_SetMemoryLimit(w->runtime,256u*1024u*1024u);
    JS_SetMaxStackSize(w->runtime,1024u*1024u);
    w->context=JS_NewContext(w->runtime);if(!w->context){JS_FreeRuntime(w->runtime);free(w);return NULL;}
    JS_SetContextOpaque(w->context,w);w->result=JS_UNDEFINED;
    JS_SetInterruptHandler(w->runtime,interrupt,w);
    return w;
}
API int sw_run(worker *w,const char *program,const char *make_request,const char *edits){
    JSContext *ctx=w->context;JS_UpdateStackTop(w->runtime);w->deadline=GetTickCount64()+45000;
    JSValue global=JS_GetGlobalObject(ctx);
    JS_SetPropertyStr(ctx,global,"postMessage",JS_NewCFunction(ctx,posted,"postMessage",1));JS_FreeValue(ctx,global);
    const char *bootstrap="globalThis.self=globalThis;globalThis.__nativeListeners=[];"
      "self.addEventListener=(t,f)=>{if(t==='message')__nativeListeners.push(f);};"
      "self.removeEventListener=(t,f)=>{if(t==='message')__nativeListeners=__nativeListeners.filter(v=>v!==f);};"
      "self.console={log(){},info(){},warn(){},error(){},debug(){}};"
      "self.performance={now:()=>Date.now()};";
    if(!evaluate(w,bootstrap,"worker setup",JS_EVAL_TYPE_GLOBAL) ||
       !evaluate(w,program,"source-worker.mjs",JS_EVAL_TYPE_MODULE) ||
       !evaluate(w,make_request,"source-input.js",JS_EVAL_TYPE_GLOBAL))return 0;
    JSContext *jobctx=NULL;int jobs;
    while((jobs=JS_ExecutePendingJob(w->runtime,&jobctx))>0){if(interrupt(ctx,w)){snprintf(w->error,sizeof(w->error),"Worker timeout");return 0;}}
    if(jobs<0)return save_error(w,"module job");
    global=JS_GetGlobalObject(ctx);
    JSValue fn=JS_GetPropertyStr(ctx,global,"__nativeMakeRequest");
    JSValue input=JS_ParseJSON(ctx,edits,strlen(edits),"edits.json");
    JSValue data=JS_IsException(input)?JS_EXCEPTION:JS_Call(ctx,fn,JS_UNDEFINED,1,&input);
    JS_FreeValue(ctx,fn);JS_FreeValue(ctx,input);
    if(JS_IsException(data)){JS_FreeValue(ctx,global);return save_error(w,"input");}
    JS_SetPropertyStr(ctx,global,"__nativeEvent",data);JS_FreeValue(ctx,global);
    if(!evaluate(w,"{const e={data:self.__nativeEvent};if(typeof self.onmessage==='function')self.onmessage(e);for(const f of self.__nativeListeners)f.call(self,e);}","message",JS_EVAL_TYPE_GLOBAL))return 0;
    while(JS_IsUndefined(w->result) && (jobs=JS_ExecutePendingJob(w->runtime,&jobctx))>0){if(interrupt(ctx,w))break;}
    if(jobs<0)return save_error(w,"Worker job");
    if(JS_IsUndefined(w->result)){snprintf(w->error,sizeof(w->error),"Worker produced no message");return 0;}
    return 1;
}
static JSValue field(worker *w,const char *path){
    JS_UpdateStackTop(w->runtime);JSContext *ctx=w->context;
    JSValue keys=JS_ParseJSON(ctx,path,strlen(path),"path"),value=JS_DupValue(ctx,w->result);
    JSValue len=JS_GetPropertyStr(ctx,keys,"length");uint32_t count=0;JS_ToUint32(ctx,&count,len);JS_FreeValue(ctx,len);
    for(uint32_t i=0;i<count && !JS_IsUndefined(value)&&!JS_IsNull(value);i++){
        JSValue key=JS_GetPropertyUint32(ctx,keys,i);JSAtom atom=JS_ValueToAtom(ctx,key);JS_FreeValue(ctx,key);
        JSValue next=JS_GetProperty(ctx,value,atom);JS_FreeAtom(ctx,atom);JS_FreeValue(ctx,value);value=next;
    }
    JS_FreeValue(ctx,keys);return value;
}
API int sw_number(worker *w,const char *path,double *result){
    JSValue v=field(w,path);
    int ok=JS_IsNumber(v) && JS_ToFloat64(w->context,result,v)==0;JS_FreeValue(w->context,v);return ok;
}
API int sw_array(worker *w,const char *path,float *dest,int capacity){
    JSContext *ctx=w->context;JSValue v=field(w,path);
    if(!JS_IsObject(v)){JS_FreeValue(ctx,v);return -1;}
    JSValue len=JS_GetPropertyStr(ctx,v,"length");int32_t n=-1;
    if(!JS_IsNumber(len)||JS_ToInt32(ctx,&n,len)<0 || n<0 || n>16000000)n=-1;
    JS_FreeValue(ctx,len);
    if(dest && n>=0 && capacity>=n){
        if(JS_GetTypedArrayType(v)==JS_TYPED_ARRAY_FLOAT32){
            size_t offset,size,stride,total;JSValue b=JS_GetTypedArrayBuffer(ctx,v,&offset,&size,&stride);
            uint8_t *raw=JS_GetArrayBuffer(ctx,&total,b);
            if(raw && offset<=total && ((size_t)n)*4<=total-offset)memcpy(dest,raw+offset,((size_t)n)*4);
            else n=-1;JS_FreeValue(ctx,b);
        }else{
            for(int32_t i=0;i<n;i++){
                JSValue x=JS_GetPropertyUint32(ctx,v,(uint32_t)i);double number;
                int ok=JS_IsNumber(x)&&JS_ToFloat64(ctx,&number,x)==0;JS_FreeValue(ctx,x);
                if(!ok){n=-1;break;}dest[i]=(float)number;
            }
        }
    }
    JS_FreeValue(ctx,v);return n;
}
API const char *sw_error(worker *w){return w->error;}
API void sw_free(worker *w){
    if(!w)return;JS_UpdateStackTop(w->runtime);
    JS_FreeValue(w->context,w->result);JS_FreeContext(w->context);JS_FreeRuntime(w->runtime);free(w);
}
