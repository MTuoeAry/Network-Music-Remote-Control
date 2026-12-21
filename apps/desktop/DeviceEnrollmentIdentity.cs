namespace Nmrc.Desktop;

// Separate from an active config: writing this file never means registration
// succeeded. A plain class avoids a record's generated ToString leaking secrets.
public sealed class DeviceEnrollmentIdentity
{
    public string ServerUrl { get; init; } = string.Empty;
    public string DeviceId { get; init; } = string.Empty;
    public string DeviceToken { get; init; } = string.Empty;
}
