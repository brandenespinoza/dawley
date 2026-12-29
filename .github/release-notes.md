**The one where the rats learn to whisper.**

Dawley is chat for communities that would rather not have a landlord. No server, no company in the middle, just your members' computers passing notes. In this version the notes got better, the locks got better, and the app finally has a face.

This is still an early test version for Mac. One download works on Apple silicon and Intel, with **macOS 13 or later**.

> **Already have a community? Read this bit, the jokes can wait.** Once the owner's app has this version, members still on 0.1.3 are paused in that community until they update too. Nothing is lost: they carry on from where they stopped. If you own a community, tell your people before you update.

## What's new

### Private messages, for when the room doesn't need to know

You can now write to one person without forty others watching you type. Pick somebody you share a community with and send a request. They can accept, decline or block, and you won't be told if they decline or block you. We have all been left on "Delivered". Now it's a feature. (Nobody can see whether you read a message. You're welcome.)

- **It's between the two of you.** The conversation doesn't belong to the community, so it survives one of you storming out.
- **Text can wait for people who are offline.** It can wait, sealed, on the computers of owners and admins, who can't read it. They can see which devices it is from and for, when it was sent, and internet addresses.
- **Pictures and files come along too**, up to 10 per message and 20 MB each, once your request is accepted. They wait only on the sender's computer and go straight to the other person's, so **you both need to be online at the same time at some point**. If two networks never let your computers connect directly, the text arrives but the files don't.

### Report

This part has no jokes in it.

- **In a community,** Report alerts the people who can remove the message, and hides it from you for good. They can see that it was you who reported it. The report goes to your community's own team, not to the makers of Dawley or to any authority. It works once the owner's app has this version.
- **In private messages,** Report blocks the sender and points you to the [CyberTipline](https://report.cybertip.org) of the National Center for Missing & Exploited Children, for sexual images or abuse of a child. Dawley sends nothing there by itself, so the report is yours to make.

### Lend your community some disk space

**Support this community**, in the community's menu, lets your computer keep copies of its files, so that people can get them while whoever posted them is offline. A slider sets how much space the community's files may take, from 1 GB up to "unlimited".

**It is off until you turn it on, and you should know why: your computer would be storing files that you have not seen.** Only do it for a community you trust. Turning it off erases the copies again, but not what you opened or sent yourself.

This replaces **Keep this community available** from 0.1.3. That switch also opened Dawley at login and kept your Mac awake, which was a lot of commitment for one checkbox. Dawley no longer does either.

### Stolen laptop? Slam the door

Signing out a lost device already locked it out of the communities you're in. Now your 12 words can also block it from joining new ones as you. So write them down, on actual paper, like it's 1987. If you use them to recover after a theft, leave **Sign out all my other devices** on and the block happens by itself. It has [a few limits](https://github.com/brandenespinoza/dawley/blob/main/docs/technical-notes.md#known-limits).

### A rat

The placeholder icon has been released back into the wild. The new one is a white rat on ruby red: a Sprague Dawley, the breed the app shares its name with. It has worked in laboratories for about a century and has never once sold anybody's data.

### Also

- Dawley no longer tells you that you are "not a member" of a community that you are very much a member of. It was having a moment while sorting its history. It now takes a breath first.
- New files in communities can be up to 20 MB each. It was 100 MB, but every one of them lives on somebody's actual computer.

## Install

1. Download `Dawley-{version}.dmg` below, open it, and drag **Dawley** onto **Applications**.
2. Open Dawley from Applications. macOS says that it could not verify the app. Click **Done**, not **Move to Trash**.
3. Open **System Settings > Privacy & Security**, scroll down to **Security**, and click **Open Anyway** next to Dawley. The button is there for about an hour after step 2.
4. Confirm, and enter your Mac's password if it asks.

After that Dawley opens normally. The warning appears because the app is not registered with Apple. Only go past it for a copy that you got from someone you trust. See [Apple's instructions](https://support.apple.com/guide/mac-help/mh40616/mac).

If macOS asks whether Dawley may find devices on your local network, or whether `bare` may accept incoming connections, click **Allow**. `bare` is the part of Dawley that connects to other members.

## Update

**From 0.1.3,** do nothing, dramatically. Dawley finds the new version within about an hour and offers to restart. If you ignore it, it updates the next time you quit.

**From 0.1.2,** install this version by hand: quit Dawley, drag the new version onto Applications, and choose **Replace**. Your communities stay. macOS will probably ask you to approve it as in steps 2 to 4. Everyone in a community should move from 0.1.2 at about the same time.

## Remove

Quit Dawley and drag it from Applications to the Trash. To erase your identity and communities on this Mac too, delete the `p2p-community` folder in `~/Library/Application Support`. That cannot be undone.

## Known limits

- Messages in a community travel directly between members, so someone who has them must be online. No always-on peer is included.
- Private messages, with or without files, have not been tested between two real networks yet. If something gets stuck, please [tell us](https://github.com/brandenespinoza/dawley/issues).
- Photos in the HEIC format, which iPhones use, can't be used as icons or profile pictures yet. Save them as JPEG first.
- Tested automatically on an Apple silicon and an Intel Mac at GitHub, on a private network. The first-open steps above come from Apple's documentation.

SHA-256: `{sha256}`
