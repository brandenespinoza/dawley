# Windows installer

One `.exe` for every PC with 64-bit Windows 10 or 11. It holds the app for Intel and AMD and the app for Arm, and installs the one that fits. GitHub builds it together with the [Mac installer](mac-installer.md#make-a-release), and tests it on both kinds of machines before it goes into the draft release.

## Build it yourself

On Windows, `npm ci` and then `npm run dist:win`. This writes the `.exe` to `dist/`. The settings are in `electron-builder.yml`.

`test/installed-windows.js` and `test/installed-update.js` install, update and remove the app. They only run with `CI=true`, on a machine that is thrown away afterwards, because they use the same places as a real copy.

## Good to know

- **It is not signed with a certificate**, so Windows can show "Windows protected your PC" for a downloaded copy. The person has to choose **More info > Run anyway**. Where Smart App Control is on, Windows can refuse it with no way around.
- **It installs for one person**, in `%LOCALAPPDATA%\Programs\p2p-community`, and doesn't ask for an administrator.
- **Communities are in `%LOCALAPPDATA%\p2p-community`.** They stay when the app is updated or uninstalled. This is not the "roaming" folder, which some workplaces copy between computers: two copies of the same data would break that person's account.
- **The firewall can ask about `bare.exe`**, which is the part that connects to other members.
- **Installed copies update themselves**, see [Updates](updates.md). The update is the same installer, which then runs without showing anything.
- **Never change `appId` in `electron-builder.yml` or `name` in `package.json`** once people have installed the app. Windows finds the installed copy by them.
