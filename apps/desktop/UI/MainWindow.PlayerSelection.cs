using System;
using System.Linq;
using System.Windows;
using System.Windows.Controls;
using Nmrc.Desktop.Players;

namespace Nmrc.Desktop;

public partial class MainWindow
{
    private bool _loadingPlayerSelection = true;
    private bool _playerSelectionEdited;

    private void RefreshPlayerChoices()
    {
        if (PlayerSelector is null || _playerSelectionEdited || PlayerSelector.IsDropDownOpen || PlayerSelector.IsKeyboardFocusWithin) return;
        var options = new[] { new PlayerOption("", "跟随系统当前播放器", true) }
            .Concat(_service.GetPlayerOptions()).ToArray();
        var previous = PlayerSelector.ItemsSource as PlayerOption[];
        if (previous is not null && previous.SequenceEqual(options)) return;
        _loadingPlayerSelection = true;
        try
        {
            PlayerSelector.ItemsSource = options;
            PlayerSelector.SelectedItem = options.FirstOrDefault(p => string.Equals(p.SourceId, _config.PreferredPlayerId ?? "", StringComparison.OrdinalIgnoreCase));
            ApplyPlayerButton.IsEnabled = false;
        }
        finally { _loadingPlayerSelection = false; }
    }

    private void OnPlayerSelectionChanged(object sender, SelectionChangedEventArgs e)
    {
        if (_loadingPlayerSelection || !IsLoaded) return;
        _playerSelectionEdited = !string.Equals(PlayerSelector.SelectedValue as string ?? "", _config.PreferredPlayerId ?? "", StringComparison.OrdinalIgnoreCase);
        ApplyPlayerButton.IsEnabled = _playerSelectionEdited;
        PlayerSelectionFeedback.Text = "";
    }

    private void OnApplyPlayerClick(object sender, RoutedEventArgs e)
    {
        if (PlayerSelector.SelectedItem is not PlayerOption choice) return;
        string? previous = _config.PreferredPlayerId;
        try
        {
            _config.PreferredPlayerId = choice.SourceId.Length == 0 ? null : choice.SourceId;
            _config.Save();
            _service.SelectPlayer(_config.PreferredPlayerId);
            _playerSelectionEdited = false;
            ApplyPlayerButton.IsEnabled = false;
            PlayerSelectionFeedback.Text = choice.SourceId.Length == 0 ? "已跟随系统当前播放器。"
                : $"已固定为{choice.Name}；未检测到它的会话时会等待，不会控制其他播放器。";
        }
        catch (Exception ex)
        {
            _config.PreferredPlayerId = previous;
            PlayerSelectionFeedback.Text = "播放器选择未完成：" + ex.Message;
        }
    }
}
