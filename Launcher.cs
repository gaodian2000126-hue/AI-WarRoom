using System;
using System.Diagnostics;
using System.Drawing;
using System.IO;
using System.Net;
using System.Threading;
using System.Windows.Forms;

static class Launcher
{
    const string Url = "http://127.0.0.1:7890";
    const string HealthUrl = "http://127.0.0.1:7890/api/health";
    static Process serverProc;
    static Process codexBridgeProc;
    static Process deepseekBridgeProc;
    static Process qwenBridgeProc;
    static NotifyIcon trayIcon;
    static bool exiting;
    static string pythonPrefixArgs = "";

    [STAThread]
    static int Main(string[] args)
    {
        string baseDir = AppDomain.CurrentDomain.BaseDirectory;
        string appDir = Path.Combine(baseDir, "AI-WarRoom");
        if (!File.Exists(Path.Combine(appDir, "server.py")))
        {
            if (File.Exists(Path.Combine(baseDir, "server.py")))
                appDir = baseDir;
        }

        string serverScript = Path.Combine(appDir, "server.py");
        if (!File.Exists(serverScript))
        {
            MessageBox.Show("未找到 server.py：" + serverScript, "AI-WarRoom", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        string pythonExe = FindPython();
        if (string.IsNullOrEmpty(pythonExe))
        {
            MessageBox.Show(
                "未找到 Python 运行时。\n\n请安装 Python 3.12 或更高版本（https://www.python.org/downloads/），"
                + "或设置环境变量 WARROOM_PYTHON 指向 python.exe。",
                "AI-WarRoom", MessageBoxButtons.OK, MessageBoxIcon.Error);
            return 1;
        }

        if (args.Length > 0 && args[0] == "--check")
        {
            return RunSelfCheck(pythonExe, appDir, serverScript);
        }

        bool createdNew;
        using (Mutex mutex = new Mutex(true, "Local\\AI_WarRoom_SingleInstance", out createdNew))
        {
            if (!createdNew)
            {
                OpenAppWindow();
                return 0;
            }

            Application.EnableVisualStyles();
            Application.SetCompatibleTextRenderingDefault(false);

            if (!IsServerHealthy())
            {
                StartServer(pythonExe, appDir, serverScript);
                if (!WaitForServer(8000))
                {
                    StopServer();
                    MessageBox.Show("AI-WarRoom 后台服务启动超时。", "AI-WarRoom", MessageBoxButtons.OK, MessageBoxIcon.Error);
                    return 1;
                }
            }

            StartBridges(pythonExe, appDir);

            Icon ico = Icon.ExtractAssociatedIcon(Application.ExecutablePath);
            ContextMenuStrip menu = new ContextMenuStrip();
            menu.Items.Add("打开 AI-WarRoom 聊天窗口", null, (s, e) => OpenAppWindow());
            menu.Items.Add("重启后台服务", null, (s, e) =>
            {
                StopBridges();
                StopServer();
                StartServer(pythonExe, appDir, serverScript);
                WaitForServer(6000);
                StartBridges(pythonExe, appDir);
                OpenAppWindow();
            });
            menu.Items.Add(new ToolStripSeparator());
            menu.Items.Add("退出 AI-WarRoom", null, (s, e) => ExitApp());

            trayIcon = new NotifyIcon
            {
                Icon = ico ?? SystemIcons.Application,
                Text = "AI-WarRoom 多 AI 群聊",
                ContextMenuStrip = menu,
                Visible = true
            };
            trayIcon.DoubleClick += (s, e) => OpenAppWindow();

            OpenAppWindow();
            Application.Run();
            StopBridges();
            StopServer();
            return 0;
        }
    }

    static int RunSelfCheck(string pythonExe, string appDir, string serverScript)
    {
        bool startedByCheck = false;
        try
        {
            if (!IsServerHealthy())
            {
                StartServer(pythonExe, appDir, serverScript);
                startedByCheck = true;
                if (!WaitForServer(8000)) return 1;
            }
            return IsServerHealthy() ? 0 : 1;
        }
        finally
        {
            if (startedByCheck) StopServer();
        }
    }

    static string FindPython()
    {
        // 1) 显式指定优先
        string envExe = Environment.GetEnvironmentVariable("WARROOM_PYTHON");
        if (!string.IsNullOrEmpty(envExe) && File.Exists(envExe)) return envExe;

        // 2) 常见安装位置（不写死版本号）
        string[] roots = {
            Environment.GetEnvironmentVariable("LOCALAPPDATA"),
            Environment.GetEnvironmentVariable("ProgramFiles"),
            Environment.GetEnvironmentVariable("ProgramFiles(x86)")
        };
        foreach (string root in roots)
        {
            if (string.IsNullOrEmpty(root)) continue;
            string dir = Path.Combine(root, "Programs", "Python");
            if (Directory.Exists(dir))
            {
                string[] subs = Directory.GetDirectories(dir);
                Array.Sort(subs, StringComparer.OrdinalIgnoreCase);
                for (int i = subs.Length - 1; i >= 0; i--)
                {
                    string exe = Path.Combine(subs[i], "python.exe");
                    if (File.Exists(exe) && !exe.ToLowerInvariant().Contains("windowsapps")) return exe;
                }
            }
            try
            {
                string[] flats = Directory.GetDirectories(root, "Python3*");
                Array.Sort(flats, StringComparer.OrdinalIgnoreCase);
                for (int i = flats.Length - 1; i >= 0; i--)
                {
                    string exe = Path.Combine(flats[i], "python.exe");
                    if (File.Exists(exe)) return exe;
                }
            }
            catch { }
        }

        // 3) PATH 上的 py 启动器（比裸 python.exe 可靠）
        string launcher = FindOnPath("py.exe");
        if (!string.IsNullOrEmpty(launcher)) { pythonPrefixArgs = "-3 "; return launcher; }

        // 4) 最后才考虑 PATH 上的 python.exe，跳过 Microsoft Store 占位 stub
        string onPath = FindOnPath("python.exe");
        if (!string.IsNullOrEmpty(onPath) && !onPath.ToLowerInvariant().Contains("windowsapps")) return onPath;

        return "";
    }

    static string FindOnPath(string name)
    {
        string path = Environment.GetEnvironmentVariable("PATH") ?? "";
        foreach (string dir in path.Split(Path.PathSeparator))
        {
            if (string.IsNullOrWhiteSpace(dir)) continue;
            try
            {
                string candidate = Path.Combine(dir.Trim('"', ' '), name);
                if (File.Exists(candidate)) return candidate;
            }
            catch { }
        }
        return "";
    }

    static bool IsServerHealthy()
    {
        try
        {
            HttpWebRequest req = (HttpWebRequest)WebRequest.Create(HealthUrl);
            req.Timeout = 1000;
            using (HttpWebResponse resp = (HttpWebResponse)req.GetResponse())
                return resp.StatusCode == HttpStatusCode.OK;
        }
        catch { return false; }
    }

    static bool WaitForServer(int timeoutMs)
    {
        DateTime deadline = DateTime.UtcNow.AddMilliseconds(timeoutMs);
        while (DateTime.UtcNow < deadline)
        {
            if (IsServerHealthy()) return true;
            Thread.Sleep(200);
        }
        return false;
    }

    static void StartServer(string pythonExe, string appDir, string serverScript)
    {
        ProcessStartInfo psi = new ProcessStartInfo
        {
            FileName = pythonExe,
            Arguments = pythonPrefixArgs + "\"" + serverScript + "\"",
            WorkingDirectory = appDir,
            UseShellExecute = false,
            CreateNoWindow = true
        };
        serverProc = Process.Start(psi);
    }

    static Process StartBridge(string pythonExe, string appDir, string scriptName)
    {
        string scriptPath = Path.Combine(appDir, scriptName);
        if (!File.Exists(scriptPath)) return null;
        try
        {
            ProcessStartInfo psi = new ProcessStartInfo
            {
                FileName = pythonExe,
                Arguments = pythonPrefixArgs + "\"" + scriptPath + "\"",
                WorkingDirectory = appDir,
                UseShellExecute = false,
                CreateNoWindow = true
            };
            return Process.Start(psi);
        }
        catch
        {
            return null;
        }
    }

    static void StartBridges(string pythonExe, string appDir)
    {
        if (codexBridgeProc == null || codexBridgeProc.HasExited)
            codexBridgeProc = StartBridge(pythonExe, appDir, "codex_bridge.py");
        if (deepseekBridgeProc == null || deepseekBridgeProc.HasExited)
            deepseekBridgeProc = StartBridge(pythonExe, appDir, "deepseek_bridge.py");
        // TODO (Qwen Option 2): enable qwen_bridge.py after Qwen OAuth login
        // if (qwenBridgeProc == null || qwenBridgeProc.HasExited)
        //     qwenBridgeProc = StartBridge(pythonExe, appDir, "qwen_bridge.py");
    }

    static void StopBridgeProcess(ref Process proc)
    {
        try
        {
            if (proc != null && !proc.HasExited)
            {
                proc.Kill();
                proc.WaitForExit(2000);
            }
        }
        catch { }
        proc = null;
    }

    static void StopBridges()
    {
        StopBridgeProcess(ref codexBridgeProc);
        StopBridgeProcess(ref deepseekBridgeProc);
        StopBridgeProcess(ref qwenBridgeProc);
    }

    static void StopServer()
    {
        try
        {
            if (serverProc != null && !serverProc.HasExited)
            {
                serverProc.Kill();
                serverProc.WaitForExit(3000);
            }
        }
        catch { }
        serverProc = null;
    }

    static void OpenAppWindow()
    {
        string[] browsers = {
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFilesX86), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Microsoft\Edge\Application\msedge.exe"),
            Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.ProgramFiles), @"Google\Chrome\Application\chrome.exe")
        };
        foreach (string b in browsers)
        {
            if (File.Exists(b))
            {
                Process.Start(new ProcessStartInfo
                {
                    FileName = b,
                    Arguments = "--app=" + Url + " --window-size=1180,760",
                    UseShellExecute = false
                });
                return;
            }
        }
        Process.Start(new ProcessStartInfo { FileName = Url, UseShellExecute = true });
    }

    static void ExitApp()
    {
        if (exiting) return;
        exiting = true;
        if (trayIcon != null) trayIcon.Visible = false;
        StopBridges();
        StopServer();
        Application.Exit();
    }
}
