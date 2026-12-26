import { spawn, type ChildProcess } from 'node:child_process';
import { existsSync, promises as fs } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import readline from 'node:readline';
import type { PsOut, PsState } from '../shared/types.ts';
import type { Directory } from './directory.ts';

/**
 * Stays alive between runs, so variables are kept. It reads one JSON request per line and answers
 * with one JSON object per line, which keeps text, objects and errors apart.
 */
const HOST = String.raw`
$ErrorActionPreference = 'Continue'; $ProgressPreference = 'SilentlyContinue'
$OutputEncoding = [Console]::OutputEncoding = New-Object System.Text.UTF8Encoding $false
$__in = New-Object System.IO.StreamReader ([Console]::OpenStandardInput()), (New-Object System.Text.UTF8Encoding $false)
$__mark = $__in.ReadLine()
function global:__send($o) { [Console]::Out.WriteLine($__mark + (ConvertTo-Json -InputObject $o -Compress -Depth 4)) }
function global:__text($v, $k) { if ($null -eq $v) { return '' }; if ($v -is [datetime]) { return $v.ToString('yyyy-MM-dd HH:mm:ss') }; if ($v -is [string]) { return $v }; if ($v -is [System.Collections.IEnumerable]) { $n = 0; $s = @(); foreach ($x in $v) { if ($n++ -ge 200) { $s += '...'; break }; $s += [string]$x }; return ($s -join '; ') }; return [string]$v }
function global:__emit($x) {
  if ($x -is [System.Management.Automation.ErrorRecord]) { $at = ''; if ($x.InvocationInfo -and $x.InvocationInfo.ScriptLineNumber) { $at = ' (' + $x.InvocationInfo.ScriptLineNumber + ')' }; __send @{ kind = 'error'; text = ([string]$x) + $at }; return }
  if ($x -is [System.Management.Automation.WarningRecord]) { __send @{ kind = 'warning'; text = [string]$x }; return }
  if ($x -is [System.Management.Automation.InformationRecord] -or $x -is [System.Management.Automation.VerboseRecord] -or $x -is [System.Management.Automation.DebugRecord]) { __send @{ kind = 'info'; text = [string]$x }; return }
  if ($null -eq $x) { return }
  $t = $x.GetType()
  if ($x -is [string] -or $t.IsPrimitive -or $x -is [datetime] -or $x -is [decimal] -or $x -is [guid]) { __send @{ kind = 'text'; text = (__text $x) }; return }
  if ($t.FullName -like 'Microsoft.PowerShell.Commands.Internal.Format.*') { $script:__fmt += ,$x; return }
  $row = [ordered]@{}
  if ($x -is [System.Collections.IDictionary]) { foreach ($k in $x.Keys) { $row[[string]$k] = __text $x[$k] } }
  else {
    $names = $null; try { $names = $x.PSStandardMembers.DefaultDisplayPropertySet.ReferencedPropertyNames } catch { }
    if (-not $names) { $names = @($x.PSObject.Properties | Where-Object { $_.IsGettable } | Select-Object -First 40 | ForEach-Object { $_.Name }) }
    foreach ($k in $names) { try { $row[[string]$k] = __text $x.$k } catch { $row[[string]$k] = '' } }
  }
  if ($row.Count) { __send @{ kind = 'row'; row = $row } } else { __send @{ kind = 'text'; text = [string]$x } }
}
__send @{ kind = 'hello'; version = [string]$PSVersionTable.PSVersion; ad = [bool](Get-Module -ListAvailable -Name ActiveDirectory) }
while ($null -ne ($__line = $__in.ReadLine())) {
  $__r = ConvertFrom-Json $__line
  $global:OneRing = $null; $global:PSDefaultParameterValues.Remove('*-AD*:Server'); $global:PSDefaultParameterValues.Remove('*-AD*:Credential')
  if ($__r.server) {
    $cred = $null; if ($__r.password) { $cred = New-Object System.Management.Automation.PSCredential $__r.user, (ConvertTo-SecureString $__r.password -AsPlainText -Force) }
    $global:OneRing = [pscustomobject]@{ Server = $__r.server; BaseDN = $__r.base; Domain = $__r.domain; Credential = $cred }
    $global:PSDefaultParameterValues['*-AD*:Server'] = $__r.server
    if ($cred) { $global:PSDefaultParameterValues['*-AD*:Credential'] = $cred }
  }
  $script:__fmt = @(); $global:WhatIfPreference = [bool]$__r.simulate
  try { . ([scriptblock]::Create($__r.script)) *>&1 | ForEach-Object { __emit $_ } } catch { $global:WhatIfPreference = $false; __emit $_ }
  $global:WhatIfPreference = $false
  if ($script:__fmt.Count) { __send @{ kind = 'text'; text = ($script:__fmt | Out-String -Width 220).TrimEnd() }; $script:__fmt = @() }
  __send @{ kind = 'done' }
}
`;
interface Session { child: ChildProcess; run: number; from: number; busy: boolean; mark: string; dir: string }

export class PowerShell {
  private sessions = new Map<string, Session>();
  private found?: Promise<PsState>;
  constructor(private out: (o: PsOut) => void) {}
  private candidates(): string[] {
    if (process.platform !== 'win32') return ['pwsh', '/usr/local/bin/pwsh', '/opt/homebrew/bin/pwsh', '/usr/local/microsoft/powershell/7/pwsh'];
    const sys = process.env.SystemRoot ?? 'C:\\Windows', pf = process.env.ProgramFiles ?? 'C:\\Program Files';
    return ['pwsh.exe', path.join(pf, 'PowerShell', '7', 'pwsh.exe'), path.join(sys, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe')];
  }
  state(): Promise<PsState> { this.found ??= this.look(); return this.found; }
  private async look(): Promise<PsState> {
    for (const shell of this.candidates()) {
      if (path.isAbsolute(shell) && !existsSync(shell)) continue;
      const r = await new Promise<string | null>(ok => { let o = ''; const c = spawn(shell, ['-NoLogo', '-NoProfile', '-NonInteractive', '-Command', "$PSVersionTable.PSVersion.ToString() + '|' + [bool](Get-Module -ListAvailable -Name ActiveDirectory)"], { windowsHide: true, stdio: ['ignore', 'pipe', 'ignore'] }); const t = setTimeout(() => c.kill(), 40000); c.stdout.on('data', (d: Buffer) => { o += d.toString(); }); c.once('error', () => { clearTimeout(t); ok(null); }); c.once('close', () => { clearTimeout(t); ok(o.trim() || null); }); });
      const m = /^([\d.]+\S*)\|(True|False)/m.exec(r ?? ''); if (m) return { shell, version: m[1], ad: m[2] === 'True' };
    }
    return { shell: null, ad: false };
  }
  private async open(id: string): Promise<Session> {
    const old = this.sessions.get(id); if (old) return old;
    const st = await this.state(); if (!st.shell) { this.found = undefined; throw new Error('PowerShell is not installed on this computer'); }
    const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'onering-ps-')), file = path.join(dir, 'host.ps1'), mark = `#${Math.random().toString(36).slice(2)}${Date.now().toString(36)}#`;
    await fs.writeFile(file, '\uFEFF' + HOST, { mode: 0o600 });
    // The password travels through standard input: it never shows in the list of processes.
    const child = spawn(st.shell, ['-NoLogo', '-NoProfile', '-NonInteractive', ...(process.platform === 'win32' ? ['-ExecutionPolicy', 'Bypass'] : []), '-File', file], { windowsHide: true, stdio: 'pipe', env: { ...process.env, NO_COLOR: '1', POWERSHELL_TELEMETRY_OPTOUT: '1', POWERSHELL_UPDATECHECK: 'Off' } });
    const s: Session = { child, run: 0, from: 0, busy: false, mark, dir }; this.sessions.set(id, s);
    const say = (o: Omit<PsOut, 'id' | 'run'>) => this.out({ id, run: s.run, ...o });
    readline.createInterface({ input: child.stdout! }).on('line', l => {
      const i = l.indexOf(mark); if (i < 0) { if (s.busy) say({ kind: 'text', text: l }); return; }
      if (i > 0 && s.busy) say({ kind: 'text', text: l.slice(0, i) });
      let m: PsOut & { kind: string }; try { m = JSON.parse(l.slice(i + mark.length)) as typeof m; } catch { return; }
      if (m.kind === ('hello' as string)) return;
      if (m.kind === 'done') { s.busy = false; say({ kind: 'done', ms: Date.now() - s.from }); return; }
      say({ kind: m.kind, text: m.text, row: m.row });
    });
    readline.createInterface({ input: child.stderr! }).on('line', l => { if (s.busy) say({ kind: 'error', text: l }); });
    child.stdin!.on('error', () => {});
    child.once('error', e => say({ kind: 'error', text: e.message }));
    child.once('close', () => { if (this.sessions.get(id) === s) this.sessions.delete(id); void fs.rm(dir, { recursive: true, force: true }).catch(() => {}); if (s.busy) say({ kind: 'exit', ms: Date.now() - s.from }); });
    child.stdin!.write(mark + '\n');
    return s;
  }
  async run(id: string, dir: Directory | null, script: string, simulate: boolean): Promise<number> {
    const s = await this.open(id); if (s.busy) throw new Error('A script is already running in this console');
    s.busy = true; s.from = Date.now(); s.run++;
    const k = dir?.credentials();
    s.child.stdin!.write(JSON.stringify({ script, simulate, server: dir?.info.host ?? '', base: dir?.info.base ?? '', domain: dir?.info.dns ?? '', user: k?.username ?? '', password: k?.password ?? '' }) + '\n');
    return s.run;
  }
  stop(id: string): void { this.sessions.get(id)?.child.kill('SIGKILL'); }
  closeAll(): void { for (const id of [...this.sessions.keys()]) this.stop(id); }
}
