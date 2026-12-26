// What only Windows can do, kept in one small program that the app starts through Windows PowerShell:
// signing in with the current session (SSPI), opening what the domain encrypted (DPAPI-NG) and reading the event log.
// It is written in C# 5 because that is what every supported Windows can compile without installing anything.
// Messages in both directions: length (4), operation (1), identifier (4), content. Numbers are little endian.
using System;
using System.Collections.Generic;
using System.Diagnostics.Eventing.Reader;
using System.IO;
using System.Runtime.InteropServices;
using System.Security;
using System.Security.Principal;
using System.Text;
using System.Threading;

namespace OneRing {
  [StructLayout(LayoutKind.Sequential)] struct Handle { public IntPtr A, B; }
  [StructLayout(LayoutKind.Sequential)] struct Buf { public int Size; public int Type; public IntPtr Data; }
  [StructLayout(LayoutKind.Sequential)] struct Desc { public int Version; public int Count; public IntPtr Buffers; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Identity { public string User; public int UserLength; public string Domain; public int DomainLength; public string Password; public int PasswordLength; public int Flags; }
  [StructLayout(LayoutKind.Sequential)] struct Sizes { public int MaxToken, MaxSignature, BlockSize, SecurityTrailer; }
  [StructLayout(LayoutKind.Sequential)] struct Negotiation { public IntPtr Package; public int State; }
  [StructLayout(LayoutKind.Sequential, CharSet = CharSet.Unicode)] struct Package { public int Capabilities; public short Version, RpcId; public int MaxToken; public string Name, Comment; }

  static class Native {
    [DllImport("secur32.dll", CharSet = CharSet.Unicode)] public static extern int AcquireCredentialsHandleW(string principal, string package, int use, IntPtr logon, IntPtr auth, IntPtr fn, IntPtr arg, out Handle cred, out long expiry);
    [DllImport("secur32.dll", CharSet = CharSet.Unicode)] public static extern int InitializeSecurityContextW(ref Handle cred, IntPtr ctx, string target, int req, int r1, int rep, IntPtr input, int r2, out Handle newCtx, ref Desc output, out int attrs, out long expiry);
    [DllImport("secur32.dll")] public static extern int CompleteAuthToken(ref Handle ctx, ref Desc token);
    [DllImport("secur32.dll")] public static extern int DeleteSecurityContext(ref Handle ctx);
    [DllImport("secur32.dll")] public static extern int FreeCredentialsHandle(ref Handle cred);
    [DllImport("secur32.dll")] public static extern int FreeContextBuffer(IntPtr p);
    [DllImport("secur32.dll")] public static extern int EncryptMessage(ref Handle ctx, int qop, ref Desc msg, int seq);
    [DllImport("secur32.dll")] public static extern int DecryptMessage(ref Handle ctx, ref Desc msg, int seq, out int qop);
    [DllImport("secur32.dll", EntryPoint = "QueryContextAttributesW")] public static extern int QuerySizes(ref Handle ctx, int attr, out Sizes s);
    [DllImport("secur32.dll", EntryPoint = "QueryContextAttributesW")] public static extern int QueryNegotiation(ref Handle ctx, int attr, out Negotiation n);
    [DllImport("ncrypt.dll")] public static extern int NCryptUnprotectSecret(out IntPtr descriptor, int flags, byte[] blob, int size, IntPtr mem, IntPtr wnd, out IntPtr data, out int length);
    [DllImport("ncrypt.dll", CharSet = CharSet.Unicode)] public static extern int NCryptCreateProtectionDescriptor(string rule, int flags, out IntPtr descriptor);
    [DllImport("ncrypt.dll")] public static extern int NCryptProtectSecret(IntPtr descriptor, int flags, byte[] data, int size, IntPtr mem, IntPtr wnd, out IntPtr blob, out int length);
    [DllImport("ncrypt.dll")] public static extern int NCryptCloseProtectionDescriptor(IntPtr d);
    [DllImport("kernel32.dll")] public static extern IntPtr LocalFree(IntPtr p);
    [DllImport("kernel32.dll")] public static extern bool CloseHandle(IntPtr h);
    [DllImport("advapi32.dll", CharSet = CharSet.Unicode, SetLastError = true)] public static extern bool LogonUserW(string user, string domain, string password, int type, int provider, out IntPtr token);
  }

  sealed class Failure : Exception { public Failure(string what, int code) : base(what + " 0x" + code.ToString("x8")) { } }

  /** Memory outside of the managed heap that is wiped and released together. */
  sealed class Mem : IDisposable {
    readonly List<KeyValuePair<IntPtr, int>> l = new List<KeyValuePair<IntPtr, int>>();
    public IntPtr Alloc(int n) { if (n < 1) n = 1; IntPtr p = Marshal.AllocHGlobal(n); l.Add(new KeyValuePair<IntPtr, int>(p, n)); return p; }
    public IntPtr Copy(byte[] b) { IntPtr p = Alloc(b.Length); Marshal.Copy(b, 0, p, b.Length); return p; }
    public Desc Bufs(params Buf[] b) { int n = Marshal.SizeOf(typeof(Buf)); IntPtr p = Alloc(n * b.Length); for (int i = 0; i < b.Length; i++) Marshal.StructureToPtr(b[i], new IntPtr(p.ToInt64() + i * n), false); Desc d = new Desc(); d.Count = b.Length; d.Buffers = p; return d; }
    public static Buf At(Desc d, int i) { return (Buf)Marshal.PtrToStructure(new IntPtr(d.Buffers.ToInt64() + i * Marshal.SizeOf(typeof(Buf))), typeof(Buf)); }
    public void Dispose() { foreach (KeyValuePair<IntPtr, int> x in l) { Marshal.Copy(new byte[x.Value], 0, x.Key, x.Value); Marshal.FreeHGlobal(x.Key); } l.Clear(); }
  }
  static class B {
    public static Buf Of(int type, int size, IntPtr p) { Buf b = new Buf(); b.Type = type; b.Size = size; b.Data = p; return b; }
    public static byte[] Read(IntPtr p, int n) { byte[] o = new byte[n]; if (n > 0) Marshal.Copy(p, o, 0, n); return o; }
  }

  /** One signed-in conversation with one server. */
  sealed class Session : IDisposable {
    Handle cred, ctx; bool hasCred, hasCtx; Sizes sizes;
    public string Pkg = ""; public int Granted;
    const int MUTUAL = 2, REPLAY = 4, SEQUENCE = 8, CONFIDENTIAL = 0x10, ALLOCATE = 0x100, INTEGRITY = 0x10000, NO_INTEGRITY = 0x800000;
    public Session(string user, string domain, string password) {
      IntPtr auth = IntPtr.Zero;
      if (user != "") { Identity id = new Identity(); id.User = user; id.UserLength = user.Length; id.Domain = domain; id.DomainLength = domain.Length; id.Password = password; id.PasswordLength = password.Length; id.Flags = 2; auth = Marshal.AllocHGlobal(Marshal.SizeOf(typeof(Identity))); Marshal.StructureToPtr(id, auth, false); }
      try { long e; int r = Native.AcquireCredentialsHandleW(null, "Negotiate", 2, IntPtr.Zero, auth, IntPtr.Zero, IntPtr.Zero, out cred, out e); if (r != 0) throw new Failure("SSPI", r); hasCred = true; }
      finally { if (auth != IntPtr.Zero) { Marshal.DestroyStructure(auth, typeof(Identity)); Marshal.FreeHGlobal(auth); } }
    }
    /** Returns true when there is nothing else to exchange. */
    public bool Step(string spn, bool seal, byte[] binding, byte[] token, out byte[] answer) {
      using (Mem m = new Mem()) {
        List<Buf> l = new List<Buf>();
        if (token.Length > 0) l.Add(B.Of(2, token.Length, m.Copy(token)));
        if (binding.Length > 0) {
          // SEC_CHANNEL_BINDINGS ties the sign-in to the certificate of this very connection.
          byte[] c = new byte[32 + binding.Length]; BitConverter.GetBytes(binding.Length).CopyTo(c, 24); BitConverter.GetBytes(32).CopyTo(c, 28); binding.CopyTo(c, 32); l.Add(B.Of(14, c.Length, m.Copy(c)));
        }
        IntPtr input = IntPtr.Zero, old = IntPtr.Zero;
        if (l.Count > 0) { input = m.Alloc(Marshal.SizeOf(typeof(Desc))); Marshal.StructureToPtr(m.Bufs(l.ToArray()), input, false); }
        if (hasCtx) { old = m.Alloc(Marshal.SizeOf(typeof(Handle))); Marshal.StructureToPtr(ctx, old, false); }
        Desc o = m.Bufs(B.Of(2, 0, IntPtr.Zero)); long e; Handle next;
        // Inside TLS a domain controller refuses a second layer of encryption, and the certificate already proves who it is.
        int req = ALLOCATE | (seal ? MUTUAL | REPLAY | SEQUENCE | CONFIDENTIAL | INTEGRITY : NO_INTEGRITY);
        int r = Native.InitializeSecurityContextW(ref cred, old, spn, req, 0, 0x10, input, 0, out next, ref o, out Granted, out e);
        if (r < 0) throw new Failure("SSPI", r);
        ctx = next; hasCtx = true;
        if (r == 0x90313 || r == 0x90314) { int x = Native.CompleteAuthToken(ref ctx, ref o); if (x < 0) throw new Failure("SSPI", x); r = r == 0x90313 ? 0 : 0x90312; }
        Buf b = Mem.At(o, 0); answer = B.Read(b.Data, b.Size); if (b.Data != IntPtr.Zero) Native.FreeContextBuffer(b.Data);
        if (r != 0) return false;
        Negotiation n; if (Native.QueryNegotiation(ref ctx, 12, out n) == 0 && n.Package != IntPtr.Zero) { Pkg = ((Package)Marshal.PtrToStructure(n.Package, typeof(Package))).Name; Native.FreeContextBuffer(n.Package); }
        if (seal) { if ((Granted & (CONFIDENTIAL | INTEGRITY)) != (CONFIDENTIAL | INTEGRITY)) throw new Exception("The server does not offer an encrypted session"); r = Native.QuerySizes(ref ctx, 0, out sizes); if (r != 0) throw new Failure("SSPI", r); }
        return true;
      }
    }
    public byte[] Wrap(byte[] data) {
      using (Mem m = new Mem()) {
        Desc d = m.Bufs(B.Of(2, sizes.SecurityTrailer, m.Alloc(sizes.SecurityTrailer)), B.Of(1, data.Length, m.Copy(data)), B.Of(9, sizes.BlockSize, m.Alloc(sizes.BlockSize)));
        int r = Native.EncryptMessage(ref ctx, 0, ref d, 0); if (r != 0) throw new Failure("SSPI", r);
        using (MemoryStream s = new MemoryStream()) { for (int i = 0; i < 3; i++) { Buf b = Mem.At(d, i); byte[] x = B.Read(b.Data, b.Size); s.Write(x, 0, x.Length); } return s.ToArray(); }
      }
    }
    public byte[] Unwrap(byte[] data) {
      using (Mem m = new Mem()) {
        Desc d = m.Bufs(B.Of(10, data.Length, m.Copy(data)), B.Of(1, 0, IntPtr.Zero)); int q;
        int r = Native.DecryptMessage(ref ctx, ref d, 0, out q); if (r != 0) throw new Failure("SSPI", r);
        // Signed but not encrypted: nothing here should ever arrive like that.
        if (q == unchecked((int)0x80000001)) throw new Exception("The server answered without encryption");
        Buf b = Mem.At(d, 1); return B.Read(b.Data, b.Size);
      }
    }
    public void Dispose() { if (hasCtx) Native.DeleteSecurityContext(ref ctx); if (hasCred) Native.FreeCredentialsHandle(ref cred); hasCtx = hasCred = false; }
  }

  public static class Host {
    static readonly Stream input = Console.OpenStandardInput(), output = Console.OpenStandardOutput();
    static readonly Dictionary<int, Session> sessions = new Dictionary<int, Session>();
    static readonly HashSet<int> stopped = new HashSet<int>();
    static bool Fill(byte[] b) { for (int at = 0; at < b.Length;) { int n = input.Read(b, at, b.Length - at); if (n <= 0) return false; at += n; } return true; }
    static void Send(byte op, int id, byte[] body) {
      byte[] h = new byte[9]; BitConverter.GetBytes(body.Length + 5).CopyTo(h, 0); h[4] = op; BitConverter.GetBytes(id).CopyTo(h, 5);
      lock (output) { output.Write(h, 0, 9); output.Write(body, 0, body.Length); output.Flush(); }
    }
    static void Send(byte op, int id, string s) { Send(op, id, Encoding.UTF8.GetBytes(s)); }
    static byte[][] Split(byte[] b) { List<byte[]> l = new List<byte[]>(); for (int i = 0; i + 4 <= b.Length;) { int n = BitConverter.ToInt32(b, i); byte[] x = new byte[n]; Buffer.BlockCopy(b, i + 4, x, 0, n); l.Add(x); i += 4 + n; } return l.ToArray(); }
    static byte[] Join(params byte[][] l) { using (MemoryStream s = new MemoryStream()) { foreach (byte[] x in l) { s.Write(BitConverter.GetBytes(x.Length), 0, 4); s.Write(x, 0, x.Length); } return s.ToArray(); } }
    static string S(byte[] b) { return Encoding.UTF8.GetString(b); }
    static Session Get(int id) { lock (sessions) { Session s; return sessions.TryGetValue(id, out s) ? s : null; } }
    static void Drop(int id) { Session s; lock (sessions) { if (sessions.TryGetValue(id, out s)) sessions.Remove(id); } if (s != null) s.Dispose(); }
    static void Try(int id, Action f) { try { f(); } catch (Exception e) { Send(9, id, e is Failure ? e.Message : e.GetType().Name + ": " + e.Message); } }
    static void Later(int id, Action f) { Thread t = new Thread(delegate() { Try(id, f); }); t.IsBackground = true; t.Start(); }

    public static void Run() {
      Send(0, 0, WindowsIdentity.GetCurrent().Name);
      byte[] h = new byte[4];
      while (Fill(h)) {
        byte[] m = new byte[BitConverter.ToInt32(h, 0)]; if (!Fill(m)) break;
        byte op = m[0]; int id = BitConverter.ToInt32(m, 1); byte[] b = new byte[m.Length - 5]; Buffer.BlockCopy(m, 5, b, 0, b.Length);
        if (op == 1) Later(id, delegate() { SignIn(id, Split(b)); });
        else if (op == 2 || op == 3) Try(id, delegate() { Session s = Get(id); if (s == null) throw new Exception("This session has ended"); Send(op, id, op == 2 ? s.Wrap(b) : s.Unwrap(b)); });
        else if (op == 4) Drop(id);
        else if (op == 5) Later(id, delegate() { byte[][] f = Split(b); Send(5, id, As(S(f[1]), S(f[2]), S(f[3]), delegate() { return Unprotect(f[0]); })); });
        else if (op == 6) Later(id, delegate() { Events(id, Split(b)); });
        else if (op == 7) Later(id, delegate() { byte[][] f = Split(b); Send(7, id, Protect(S(f[0]), f[1])); });
        else if (op == 8) lock (stopped) stopped.Add(id);
      }
    }
    static void SignIn(int id, byte[][] f) {
      Session s = Get(id); if (s == null) { s = new Session(S(f[1]), S(f[2]), S(f[3])); lock (sessions) sessions[id] = s; }
      try { byte[] answer; bool done = s.Step(S(f[0]), S(f[5]) == "1", f[4], f[6], out answer); Send(1, id, Join(new byte[] { (byte)(done ? 1 : 0) }, answer, Encoding.UTF8.GetBytes(s.Pkg ?? ""))); }
      catch { Drop(id); throw; }
    }
    /** Runs something with the account of the connection. Without one, with the session of Windows. */
    static byte[] As(string user, string domain, string password, Func<byte[]> f) {
      if (user == "") return f();
      IntPtr t; if (!Native.LogonUserW(user, domain == "" ? null : domain, password, 9, 3, out t)) throw new Failure("LOGON", Marshal.GetLastWin32Error());
      try { using (WindowsImpersonationContext c = WindowsIdentity.Impersonate(t)) return f(); } finally { Native.CloseHandle(t); }
    }
    static byte[] Unprotect(byte[] blob) {
      IntPtr d, p; int n; int r = Native.NCryptUnprotectSecret(out d, 0x40, blob, blob.Length, IntPtr.Zero, IntPtr.Zero, out p, out n); if (r != 0) throw new Failure("NCRYPT", r);
      try { return B.Read(p, n); } finally { Marshal.Copy(new byte[n], 0, p, n); Native.LocalFree(p); if (d != IntPtr.Zero) Native.NCryptCloseProtectionDescriptor(d); }
    }
    /** Only the tests need this: it makes what a computer with LAPS would store. */
    static byte[] Protect(string rule, byte[] data) {
      IntPtr d, p; int n, r = Native.NCryptCreateProtectionDescriptor(rule, 0, out d); if (r != 0) throw new Failure("NCRYPT", r);
      r = Native.NCryptProtectSecret(d, 0x40, data, data.Length, IntPtr.Zero, IntPtr.Zero, out p, out n); Native.NCryptCloseProtectionDescriptor(d); if (r != 0) throw new Failure("NCRYPT", r);
      try { return B.Read(p, n); } finally { Native.LocalFree(p); }
    }
    static void Events(int id, byte[][] f) {
      string user = S(f[1]), server = S(f[0]); EventLogSession s; int max = int.Parse(S(f[5])), n = 0;
      if (server == "") s = new EventLogSession();
      else if (user == "") s = new EventLogSession(server);
      else { SecureString pw = new SecureString(); foreach (char c in S(f[3])) pw.AppendChar(c); s = new EventLogSession(server, S(f[2]) == "" ? null : S(f[2]), user, pw, SessionAuthentication.Negotiate); }
      using (s) {
        EventLogQuery q = new EventLogQuery("Security", PathType.LogName, S(f[4])); q.Session = s; q.ReverseDirection = S(f[6]) != "1";
        using (EventLogReader r = new EventLogReader(q)) for (EventRecord e = r.ReadEvent(); e != null; e = r.ReadEvent()) using (e) {
          lock (stopped) if (stopped.Remove(id)) break;
          if (n++ >= max) { Send(8, id, "LIMIT"); return; }
          Send(6, id, e.ToXml());
        }
      }
      lock (stopped) stopped.Remove(id);
      Send(8, id, "");
    }
  }
}
