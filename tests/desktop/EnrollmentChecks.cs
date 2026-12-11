using System.Text.Json;
using Nmrc.Desktop;

internal static class EnrollmentChecks
{
    public static void Run(string root)
    {
        var directory = Path.Combine(root, "enrollment");
        var file = Path.Combine(root, "device.json");
        var signed = new ClientConfig { DeviceId = "dev_enrollment", DeviceToken = "enrollment-fixture-not-a-network-token" };
        File.WriteAllText(file, JsonSerializer.Serialize(signed));
        Require(ClientConfig.Load(directory).ServerUrl == ClientConfig.PublicServerUrl, "fresh install uses production");
        var imported = ClientConfig.ImportEnrollment(file, directory);
        Require(imported.IsRegistered && ClientConfig.Load(directory).DeviceToken == signed.DeviceToken, "signed identity persists");
        Require(File.Exists(Path.Combine(directory, "config.json.bak")), "import creates valid recovery backup");
        var before = File.ReadAllBytes(Path.Combine(directory, "config.json"));
        ExpectInvalid(() => ClientConfig.ImportEnrollment(file, directory));
        Require(before.SequenceEqual(File.ReadAllBytes(Path.Combine(directory, "config.json"))), "existing identity cannot be overwritten");
        Console.WriteLine("PASS: first enrollment persists an independent identity; existing identity is never overwritten");

        var badDirectory = Path.Combine(root, "bad-enrollment");
        File.WriteAllText(file, "{broken-json");
        ExpectInvalid(() => ClientConfig.ImportEnrollment(file, badDirectory));
        signed.ServerUrl = "wss://elsewhere.invalid/ws";
        File.WriteAllText(file, JsonSerializer.Serialize(signed));
        ExpectInvalid(() => ClientConfig.ImportEnrollment(file, badDirectory));
        Require(!Directory.Exists(badDirectory), "invalid source creates no destination config");
        Console.WriteLine("PASS: malformed or redirected enrollment files cannot write credentials or initiate connections");

        File.WriteAllText(Path.Combine(directory, "config.json"), "{}");
        Require(ClientConfig.Load(directory).DeviceId == signed.DeviceId, "same identity recovers from backup");
        File.WriteAllText(Path.Combine(directory, "config.json"), "{}");
        File.WriteAllText(Path.Combine(directory, "config.json.bak"), "{}");
        ExpectInvalid(() => ClientConfig.ImportEnrollment(file, directory));
        Console.WriteLine("PASS: existing damaged identity stops enrollment instead of silently replacing authorizations");
    }

    private static void ExpectInvalid(Action action)
    {
        try { action(); } catch (InvalidDataException) { return; }
        throw new Exception("Expected enrollment rejection");
    }
    private static void Require(bool value, string message) { if (!value) throw new Exception(message); }
}
