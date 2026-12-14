# WorldCall Desktop Companion (Windows)

The desktop companion is the native Windows part of the WorldCall game sidebar. The regular browser/PWA cannot observe other desktop applications or keep a window above another program.

## How it works

1. Install and open WorldCall Desktop.
2. Sign in to your WorldCall account in its main window.
3. Leave the desktop companion running in the Windows notification area.
4. When a fullscreen window or a recognised game process becomes foreground, WorldCall asks whether to open the sidebar.
5. Choose Open sidebar. A round WorldCall bubble appears at the right edge.
6. Click the bubble to expand the panel. It includes personal calls, group or party voice, in-call controls, Gaming, the session timer, VULCAN FX and Messages.
7. Open Personal, then My profile, then Game sidebar overlay to turn game detection and the floating bubble off or on.

The main WorldCall window shares its sign-in session with the overlay window. Sign in once in the desktop app. The installer registers WorldCall to start with Windows; later starts run quietly in the notification area.

## Detection and compatibility notes

- Game detection is local to this PC. The companion reads only the foreground process name, window title and window bounds to decide whether to show the prompt. It does not upload this information.
- Detection uses a fullscreen-window check and recognisable game names. Some windowed games with uncommon executable names may not trigger automatically. The tray menu can still show the bubble.
- Some exclusive-fullscreen games block third-party always-on-top windows. Borderless fullscreen/windowed mode is generally the most compatible display mode for overlays.
- Keep the companion running in the notification area for game detection. Closing the main window hides it; use the tray menu to reopen or quit.
- This first version targets Windows x64. It does not inject into games, read game memory, capture game input, or modify game files.
- Group voice is subject to the existing WorldCall group-call participant limit and network requirements.

## Build

Users can download the current installer from the WorldCall header using **Windows app**, or directly from https://github.com/AJIHAAN1202/worldcall/releases/latest/download/WorldCall-Setup.exe.

For development, run npm install and then npm run dist:win from this folder. The installer is emitted under dist/. The GitHub Actions workflow builds the installer on a Windows runner, uploads a workflow artifact, and publishes the same installer as a public GitHub Release.
