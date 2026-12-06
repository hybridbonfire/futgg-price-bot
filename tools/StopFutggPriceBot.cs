using System;
using System.Collections.Generic;
using System.Diagnostics;
using System.IO;
using System.Linq;
using System.Management;
using System.Net;
using System.Net.Sockets;
using System.Threading;

internal static class StopFutggPriceBot
{
    private const string ProjectName = "futgg-price-bot";
    private const string ShutdownUrl = "http://127.0.0.1:4321/api/app/shutdown";
    private const int Port = 4321;

    private static readonly string ProjectRoot = Path.GetFullPath(AppDomain.CurrentDomain.BaseDirectory);

    private static int Main()
    {
        Console.Title = "Stop FUT.GG Price Bot";
        Console.WriteLine("Stopping FUT.GG Price Bot...");

        TryRequestCleanShutdown();

        if (WaitForPortToClose(TimeSpan.FromSeconds(8)))
        {
            Console.WriteLine("Bot server stopped cleanly.");
            KillLeftoverProjectProcesses();
            return 0;
        }

        Console.WriteLine("Clean shutdown did not finish, checking for stuck local bot processes...");
        var killed = KillLeftoverProjectProcesses();

        if (WaitForPortToClose(TimeSpan.FromSeconds(5)))
        {
            Console.WriteLine(killed > 0
                ? "Stopped stuck bot processes."
                : "Bot server is no longer listening.");
            return 0;
        }

        Console.WriteLine("Port 4321 is still active. You may need to run this as Administrator.");
        return 1;
    }

    private static void TryRequestCleanShutdown()
    {
        try
        {
            var request = (HttpWebRequest)WebRequest.Create(ShutdownUrl);
            request.Method = "POST";
            request.Timeout = 3000;
            request.ReadWriteTimeout = 3000;

            using (var response = (HttpWebResponse)request.GetResponse())
            {
                Console.WriteLine("Clean shutdown requested.");
            }
        }
        catch
        {
            Console.WriteLine("Bot did not answer the clean shutdown request.");
        }
    }

    private static bool WaitForPortToClose(TimeSpan timeout)
    {
        var deadline = DateTime.UtcNow.Add(timeout);

        while (DateTime.UtcNow < deadline)
        {
            if (!IsPortOpen())
            {
                return true;
            }

            Thread.Sleep(500);
        }

        return !IsPortOpen();
    }

    private static bool IsPortOpen()
    {
        try
        {
            using (var client = new TcpClient())
            {
                var result = client.BeginConnect("127.0.0.1", Port, null, null);
                var connected = result.AsyncWaitHandle.WaitOne(300);

                if (!connected)
                {
                    return false;
                }

                client.EndConnect(result);
                return true;
            }
        }
        catch
        {
            return false;
        }
    }

    private static int KillLeftoverProjectProcesses()
    {
        var processes = LoadProcesses();
        var roots = processes.Values
            .Where(IsProjectBotProcess)
            .Select(process => process.ProcessId)
            .ToList();

        if (!roots.Any())
        {
            Console.WriteLine("No matching FUT.GG bot process tree found.");
            return 0;
        }

        var processIdsToKill = new HashSet<int>(roots);
        var expanded = true;

        while (expanded)
        {
            expanded = false;

            foreach (var process in processes.Values)
            {
                if (process.ParentProcessId.HasValue &&
                    processIdsToKill.Contains(process.ParentProcessId.Value) &&
                    processIdsToKill.Add(process.ProcessId))
                {
                    expanded = true;
                }
            }
        }

        var orderedIds = processIdsToKill
            .OrderByDescending(processId => GetDepth(processId, processes))
            .ToList();
        var killed = 0;

        foreach (var processId in orderedIds)
        {
            try
            {
                var process = Process.GetProcessById(processId);
                Console.WriteLine("Stopping PID " + processId + " (" + process.ProcessName + ")");
                process.Kill();
                process.WaitForExit(3000);
                killed += 1;
            }
            catch
            {
                // The process may have already exited after the clean shutdown request.
            }
        }

        return killed;
    }

    private static bool IsProjectBotProcess(ProcessInfo process)
    {
        if (process.ProcessId == Process.GetCurrentProcess().Id)
        {
            return false;
        }

        var commandLine = Normalize(process.CommandLine);
        var projectRoot = Normalize(ProjectRoot);
        var processName = Normalize(process.Name);

        if (!commandLine.Contains(projectRoot) && !commandLine.Contains(ProjectName.ToLowerInvariant()))
        {
            return false;
        }

        if (!processName.Contains("node") && !processName.Contains("npm") && !processName.Contains("cmd"))
        {
            return false;
        }

        return commandLine.Contains("src/server.mjs") ||
               commandLine.Contains("npm-cli.js") ||
               commandLine.Contains("npm.cmd") ||
               commandLine.Contains("npm start");
    }

    private static string Normalize(string value)
    {
        return (value ?? string.Empty)
            .Replace("\\", "/")
            .ToLowerInvariant();
    }

    private static int GetDepth(int processId, IDictionary<int, ProcessInfo> processes)
    {
        var depth = 0;
        var seen = new HashSet<int>();
        var currentId = processId;

        while (processes.ContainsKey(currentId) &&
               processes[currentId].ParentProcessId.HasValue &&
               seen.Add(currentId))
        {
            depth += 1;
            currentId = processes[currentId].ParentProcessId.Value;
        }

        return depth;
    }

    private static Dictionary<int, ProcessInfo> LoadProcesses()
    {
        var result = new Dictionary<int, ProcessInfo>();

        using (var searcher = new ManagementObjectSearcher(
            "SELECT ProcessId, ParentProcessId, Name, CommandLine FROM Win32_Process"))
        {
            foreach (ManagementObject item in searcher.Get())
            {
                var processId = Convert.ToInt32(item["ProcessId"]);
                var parentProcessId = item["ParentProcessId"] == null
                    ? (int?)null
                    : Convert.ToInt32(item["ParentProcessId"]);

                result[processId] = new ProcessInfo
                {
                    ProcessId = processId,
                    ParentProcessId = parentProcessId,
                    Name = Convert.ToString(item["Name"]) ?? string.Empty,
                    CommandLine = Convert.ToString(item["CommandLine"]) ?? string.Empty
                };
            }
        }

        return result;
    }

    private sealed class ProcessInfo
    {
        public int ProcessId { get; set; }
        public int? ParentProcessId { get; set; }
        public string Name { get; set; }
        public string CommandLine { get; set; }
    }
}
