# Spec Delta

## ADDED Requirements

### Requirement: Browser-Safe Tab Shortcuts and Single-Tab Web Canvas Relief
`ShellShortcutsBridge` SHALL distinguish Web browsers from Tauri Desktop so Web does not hijack browser-native `Cmd+W` / `Cmd+Shift+T` / `Cmd+1..9` tab shortcuts, and Web workspace chrome SHALL auto-collapse the internal `WorkspaceTabStrip` when `tabs.length <= 1` to reclaim vertical writing height.

#### Scenario: Opening a single workspace route in Web browser vs Desktop app
- **WHEN** a user views a single open document or view (`tabs.length <= 1`) in a Web browser and presses `Cmd+W` or reads the top canvas
- **THEN** the internal `WorkspaceTabStrip` remains collapsed on Web freeing 36–40px of vertical height, while `Cmd+W` is never hijacked away from native browser tab management (whereas Tauri Desktop keeps internal tab bar and tab shortcuts active)
