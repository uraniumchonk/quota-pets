"""The double-click file for his PC: takes the two empty lines off the orange cat's sign, whatever version is installed. Writes sign.cmd, then plays the change on every version git knows."""
import json, subprocess, sys
from pathlib import Path
R = str(Path(__file__).resolve().parent.parent); H = Path(R) / "dist"; H.mkdir(exist_ok=True)
OLD = ["const rows = (Array.isArray(ch.quota) ? ch.quota : []).map(item => {", "const rows = (ch.quota || []).map(item => {"]
NEW = "let items = Array.isArray(ch.quota) ? ch.quota : []; const listed = items.filter(item => quota[item.provider] && quota[item.provider].enabled !== false); if (listed.length) items = listed; const rows = items.map(item => {"
PS = f"""$ErrorActionPreference = 'Stop'; try {{ $p = Get-Process QuotaPets -ErrorAction SilentlyContinue | Where-Object Path | Select-Object -First 1; if (-not $p) {{ throw '小貓沒有在跑。先把小貓叫出來，再點一次這個檔。' }}; $exe = $p.Path; $js = Join-Path (Split-Path $exe) 'resources\\app\\renderer\\js\\quota.js'; if (-not (Test-Path -LiteralPath $js)) {{ throw ('找不到要改的檔：' + $js) }}; $t = [IO.File]::ReadAllText($js); if ($t.Contains('const listed')) {{ '這台已經改過了，不用再弄。' }} else {{ $new = '{NEW}'; $n = $t.Replace('{OLD[0]}', $new).Replace('{OLD[1]}', $new); if ($n -eq $t) {{ throw '這台的版本跟我想的不一樣，什麼都沒改。' }}; Copy-Item -LiteralPath $js -Destination ($js + '.bak') -Force; [IO.File]::WriteAllText($js, $n); Get-Process QuotaPets -ErrorAction SilentlyContinue | Stop-Process -Force; Start-Sleep 1; Start-Process -FilePath $exe; '好了，小貓重開了，牌子上只剩在用的額度。' }} }} catch {{ $_.Exception.Message }}"""
assert '"' not in PS and "%" not in PS and "\n" not in PS and len(PS) < 7500
(H / "sign.cmd").write_bytes(f'@echo off\r\nchcp 65001 >nul\r\npowershell -NoProfile -Command "{PS}"\r\npause\r\n'.encode("utf-8"))
PLAY = """const fs=require('fs'),vm=require('vm');const src=fs.readFileSync(0,'utf8');const c={QP:{},window:{},console};c.window.QP=c.QP;vm.createContext(c);vm.runInContext(src,c);
const w=(id,u)=>({id,used_pct:u,remaining_pct:100-u,resets_at:null});const ch={quota:[{provider:'claude',window:'5h',label:'5h'},{provider:'claude',window:'7d',label:'7d'},{provider:'claude2',window:'5h',label:'b5'},{provider:'claude2',window:'7d',label:'b7'}]};
const f=e=>c.QP.buildContext(ch,{quota:{claude:{ok:true,windows:[w('5h',10),w('7d',20)]},claude2:e}},{},Date.now()).rows.length;console.log([f({ok:null,enabled:false,windows:[]}),f({ok:true,windows:[w('5h',1),w('7d',2)]})].join());"""
g = lambda *a: subprocess.run(["git", "-C", R, *a], capture_output=True, text=True).stdout
for h in [x for x in g("log", "--format=%h %cd", "--date=format:%m-%d", "--", "app/renderer/js/quota.js").split("\n") if x]:
    s = g("show", h.split()[0] + ":app/renderer/js/quota.js"); n = s.replace(OLD[0], NEW).replace(OLD[1], NEW)
    r = subprocess.run(["node", "-e", PLAY], input=n, capture_output=True, text=True); b = subprocess.run(["node", "-e", PLAY], input=s, capture_output=True, text=True)
    print(h, "改到了" if n != s else "本來就有", "｜改前（結束了、還在）", b.stdout.strip() or b.stderr[-120:], "｜改後", r.stdout.strip() or r.stderr[-160:])
