using System.Text.Json;
using Nmrc.Desktop;

internal static class ConfigChecks
{
    public static void Run(string root)
    {
        string directory = Path.Combine(root, "config");
        string primary = Path.Combine(directory, "config.json");
        string backup = primary + ".bak";
        var config = ClientConfig.Load(directory);
        Require(!config.IsRegistered && !File.Exists(primary), "fresh install must not create credentials");
        config.DeviceId = "dev_config_check";
        config.DeviceToken = "config-check-token-never-used-on-network";
        config.DeviceName = "Config checks";
        config.Save();
        Require(File.Exists(backup) && ClientConfig.Load(directory).DeviceId == config.DeviceId, "first registration must have an identity backup");
        config.AutoStart = true;
        config.Save();
        Require(ClientConfig.Load(directory).AutoStart, "atomic save must preserve changed setting");
        Console.WriteLine("PASS: first registration and subsequent saves keep a valid identity backup");

        File.WriteAllText(primary, "{\"DeviceId\":");
        var recovered = ClientConfig.Load(directory);
        Require(recovered.DeviceId == config.DeviceId && recovered.DeviceToken == config.DeviceToken && recovered.RecoveryNotice is not null,
            "truncated primary must recover exact previous identity");
        Require(ClientConfig.Load(directory).IsRegistered, "recovered primary must be repaired");
        Console.WriteLine("PASS: damaged config recovers the original identity and repairs primary");

        File.Delete(primary);
        File.WriteAllText(primary + ".writing-interrupted", "partial temporary write");
        recovered = ClientConfig.Load(directory);
        Require(recovered.DeviceId == config.DeviceId, "missing primary must recover backup, ignoring temporary writes");
        File.WriteAllText(primary, "{}");
        Require(ClientConfig.Load(directory).DeviceId == config.DeviceId, "missing fields must not create a fresh identity");
        Console.WriteLine("PASS: missing primary and incomplete config never bypass identity recovery");

        byte[] original = File.ReadAllBytes(primary);
        config.ServerUrl = "https://invalid-for-websocket.example";
        ExpectInvalid(() => config.Save());
        Require(File.ReadAllBytes(primary).SequenceEqual(original), "invalid URL must not alter saved config");
        config.ServerUrl = "ws://127.0.0.1:8787/ws";
        config.DeviceId = "dev_different";
        ExpectInvalid(() => config.Save());
        Require(File.ReadAllBytes(primary).SequenceEqual(original), "accidental identity replacement must be rejected");
        Console.WriteLine("PASS: invalid server addresses and identity replacement cannot overwrite valid config");

        using (var locked = new FileStream(primary, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
        using (var lockedBackup = new FileStream(backup, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            ExpectInvalid(() => ClientConfig.Load(directory));
        Require(File.ReadAllBytes(primary).SequenceEqual(original), "unreadable config must remain untouched");
        File.WriteAllText(primary, "null");
        File.WriteAllText(backup, JsonSerializer.Serialize(new ClientConfig()));
        ExpectInvalid(() => ClientConfig.Load(directory));
        File.WriteAllText(backup, "{}");
        ExpectInvalid(() => ClientConfig.Load(directory));
        Require(File.ReadAllText(primary) == "null" && File.ReadAllText(backup) == "{}", "two invalid files must remain inspectable");
        Console.WriteLine("PASS: unreadable or doubly damaged configuration stops instead of registering again");

        // 模拟首次注册已写备份、但尚未替换未注册的主文件时进程被中断。
        File.WriteAllText(primary, JsonSerializer.Serialize(new ClientConfig()));
        File.WriteAllText(backup, JsonSerializer.Serialize(new ClientConfig { DeviceId = "dev_registered", DeviceToken = "registered-token" }));
        using (var lockedBackup = new FileStream(backup, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            ExpectInvalid(() => ClientConfig.Load(directory));
        Require(ClientConfig.Load(directory).DeviceId == "dev_registered", "interrupted registration must use persisted identity");
        Console.WriteLine("PASS: interrupted first registration restores the already persisted device identity");

        File.WriteAllText(primary, JsonSerializer.Serialize(new ClientConfig()));
        File.Delete(backup);
        var oldUnregistered = ClientConfig.Load(directory);
        string registeredBackup = JsonSerializer.Serialize(new ClientConfig { DeviceId = "dev_registered", DeviceToken = "registered-token" });
        File.WriteAllText(backup, registeredBackup);
        using (var lockedBackup = new FileStream(backup, FileMode.Open, FileAccess.ReadWrite, FileShare.None))
            ExpectInvalid(() => oldUnregistered.Save());
        ExpectInvalid(() => oldUnregistered.Save());
        Require(File.ReadAllText(backup) == registeredBackup, "an older unregistered object must not overwrite a persisted identity backup");
        Console.WriteLine("PASS: unknown or registered backup identities cannot be replaced by an unregistered config");
    }

    private static void ExpectInvalid(Action action)
    {
        try { action(); } catch (InvalidDataException) { return; }
        throw new Exception("Expected invalid configuration to be rejected");
    }
    private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
}
