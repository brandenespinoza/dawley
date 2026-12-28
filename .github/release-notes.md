An early test version of Dawley for Mac. One download for Apple silicon and Intel, **macOS 13 or later**.

## Install

1. Download `Dawley-{version}.dmg` below, open it, and drag **Dawley** onto **Applications**.
2. Open Dawley from Applications. macOS says that it could not verify the app. Click **Done**, not **Move to Trash**.
3. Open **System Settings > Privacy & Security**, scroll down to **Security**, and click **Open Anyway** next to Dawley. The button is there for about an hour after step 2.
4. Confirm, and enter your Mac's password if it asks.

After that Dawley opens normally. The warning appears because the app is not registered with Apple. Only go past it for a copy that you got from someone you trust. See [Apple's instructions](https://support.apple.com/guide/mac-help/mh40616/mac).

If macOS asks whether Dawley may find devices on your local network, or whether `bare` may accept incoming connections, click **Allow**. `bare` is the part of Dawley that connects to other members.

## Update

From 0.1.3 on, Dawley looks for new versions by itself and offers to restart when one is ready.

Coming from 0.1.2, install this version by hand: quit Dawley, drag the new version onto Applications, and choose **Replace**. Your communities stay. macOS will probably ask you to approve it as in steps 2 to 4. Everyone in a community should move from 0.1.2 at about the same time.

## Remove

Quit Dawley and drag it from Applications to the Trash. To erase your identity and communities on this Mac too, delete the `p2p-community` folder in `~/Library/Application Support`. That cannot be undone.

## Known limits

- Messages travel directly between members, so someone who has them must be online. No always-on peer is included.
- Photos in the HEIC format, which iPhones use, can't be used as icons or profile pictures yet. Save them as JPEG first.
- The icon is a placeholder.
- Tested automatically on an Apple silicon and an Intel Mac at GitHub, on a private network. The first-open steps above come from Apple's documentation.

SHA-256: `{sha256}`
