using Nmrc.Desktop;

internal static class BindingManagementChecks
{
    public static void Run()
    {
        BoundClient Entry(string id, bool online, long boundAt, long? seen = null, string name = "iPhone")
            => new(id, name, online, boundAt, seen);

        var named = BindingManagement.Analyze(new[]
        {
            Entry("bnd_c", false, 100, 300), Entry("bnd_b", false, 100, 100), Entry("bnd_a", false, 100, 100),
        });
        Require(named.OrderedBindings.Count == 3 && named.OrderedBindings.Select(b => b.BindingId).SequenceEqual(new[] { "bnd_c", "bnd_a", "bnd_b" }),
            "same-named authorizations must remain separate with stable ID tie ordering");
        Require(named.Keeper?.BindingId == "bnd_c" && named.RevokeBindingIds.Count == 2, "unique recent authorization may be retained explicitly");
        Console.WriteLine("PASS: same-named authorizations remain separate and order deterministically");

        var online = BindingManagement.Analyze(new[]
        {
            Entry("bnd_new", false, 100, 900), Entry("bnd_live", true, 100, 200), Entry("bnd_old", false, 100, 150),
        });
        Require(online.CanCleanup && online.Keeper?.BindingId == "bnd_live" && online.OrderedBindings[0].BindingId == "bnd_live",
            "sole online authorization must be kept even if an offline record looks newer");
        Require(online.RevokeBindingIds.SequenceEqual(new[] { "bnd_new", "bnd_old" }), "cleanup IDs must explicitly exclude the online keeper");
        Console.WriteLine("PASS: sole online authorization is protected ahead of newer offline records");

        var offline = BindingManagement.Analyze(new[]
        {
            Entry("bnd_seen", false, 100, 500), Entry("bnd_never", false, 250), Entry("bnd_old", false, 300, 350),
        });
        Require(offline.CanCleanup && offline.Keeper?.BindingId == "bnd_seen", "offline plan must retain the unique most-recent activity");
        Require(BindingManagement.LastActivity(Entry("bnd_never", false, 250)) == 250, "unseen authorization must use its binding time");
        Console.WriteLine("PASS: offline cleanup retains unique most-recent activity using binding-time fallback");

        var multipleOnline = BindingManagement.Analyze(new[] { Entry("a", true, 100, 200), Entry("b", true, 100, 300), Entry("c", false, 100, 400) });
        var tiedOffline = BindingManagement.Analyze(new[] { Entry("a", false, 100, 300), Entry("b", false, 100, 300) });
        var unknownOffline = BindingManagement.Analyze(new[] { Entry("a", false, 0), Entry("b", false, 0) });
        foreach (var ambiguous in new[] { multipleOnline, tiedOffline, unknownOffline })
            Require(!ambiguous.CanCleanup && ambiguous.Keeper is null && ambiguous.RevokeBindingIds.Count == 0 && !string.IsNullOrEmpty(ambiguous.CleanupUnavailableReason),
                "ambiguous activity must not silently choose an authorization to retain");
        Console.WriteLine("PASS: multiple online, tied and unknown activity produce no automatic cleanup plan");

        foreach (var limited in new[]
        {
            BindingManagement.Analyze(Array.Empty<BoundClient>()),
            BindingManagement.Analyze(new[] { Entry("only", true, 100, 200) }),
            BindingManagement.Analyze(new[] { Entry("only", false, 100, 200) }),
        }) Require(!limited.CanCleanup && limited.RevokeBindingIds.Count == 0, "zero or single authorization has nothing to revoke");
        Console.WriteLine("PASS: zero or single authorization never creates revocation candidates");

        ExpectInvalid(() => BindingManagement.Analyze(null!));
        ExpectInvalid(() => BindingManagement.Analyze(new[] { Entry("", false, 100), Entry("good", false, 200) }));
        ExpectInvalid(() => BindingManagement.Analyze(new[] { Entry("same", false, 100), Entry("same", false, 200) }));
        ExpectInvalid(() => BindingManagement.Analyze(new BoundClient[] { null!, Entry("good", false, 200) }));
        Console.WriteLine("PASS: missing, duplicate or null authorization identities are rejected safely");
    }

    private static void Require(bool condition, string message) { if (!condition) throw new Exception(message); }
    private static void ExpectInvalid(Action action)
    {
        try { action(); } catch (ArgumentException) { return; }
        throw new Exception("Expected unsafe authorization input to be rejected");
    }
}
