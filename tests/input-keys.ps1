# pwsh -NoProfile -File ./tests/input-keys.ps1 -EditorPath '.../Editor/Unity.exe'
# Isolate the converter's actual source-key parser. Load the KeyCode enum from
# managed metadata only. No Unity process or native input device is required.
param([Parameter(Mandatory)][string]$EditorPath)
$ErrorActionPreference = 'Stop'
$engine = Join-Path (Split-Path -Parent (Resolve-Path -LiteralPath $EditorPath)) 'Data/Managed/UnityEngine/UnityEngine.CoreModule.dll'
$key = [Reflection.Assembly]::LoadFrom($engine).GetType('UnityEngine.KeyCode', $true)
$enum = foreach ($name in $key.GetEnumNames()) {
    $name + '=' + [int]([Enum]::Parse($key,$name))
}
$template = Get-Content -LiteralPath (Join-Path $PSScriptRoot '../src/capture-unity/NativeInteractionUI.cs.txt') -Raw
$first = $template.IndexOf('public static class NativeSceneInput')
$last = $template.IndexOf('#if ENABLE_INPUT_SYSTEM', $first)
if ($first -lt 0 -or $last -le $first) {throw 'Cannot isolate source key decoder'}
$source = $template.Substring($first,$last-$first)
Add-Type -TypeDefinition @"
using System;
using System.Collections.Generic;
namespace InputTests {
    public enum KeyCode { $($enum -join ',') }
    $source
    }
}
"@

$cases = @{
    'KeyA'='A'; 'a'='A'; '1'='Alpha1'; 'Digit9'='Alpha9'; 'ArrowLeft'='LeftArrow';
    'ArrowRight'='RightArrow'; ' '='Space'; 'Spacebar'='Space'; 'Shift'='LeftShift';
    'ShiftRight'='RightShift'; 'ControlLeft'='LeftControl'; 'AltRight'='RightAlt';
    'Enter'='Return'; 'NumpadEnter'='KeypadEnter'; 'Numpad8'='Keypad8';
    'NumpadDecimal'='KeypadPeriod'; 'NumpadAdd'='KeypadPlus'; 'NumpadSubtract'='KeypadMinus';
    'NumpadEqual'='KeypadEquals'; 'KeypadPlus'='KeypadPlus'; 'F1'='F1'; 'unmapped'='None'
}
foreach ($pass in 1..2) {
    foreach ($entry in $cases.GetEnumerator()) {
        $actual = [InputTests.NativeSceneInput]::SourceKey($entry.Key)
        if ($actual.ToString() -cne $entry.Value) {throw "Unexpected key for $($entry.Key) -> $actual"}
    }
}
"Passed $($cases.Count) bindings, first use and cached lookup."
