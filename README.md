# Dawley

**A home for your community that no company runs.**

Dawley is a desktop chat app for communities. It has rooms, announcement channels, polls and moderators, much like Telegram. The difference is where it lives: on your members' own computers. No company hosts your community, so no company can suspend it, sell it or change its rules.

![A room in Dawley, with replies, reactions and a poll](docs/images/room.png)

> **Dawley is an early proof of concept.** It works, but no real community has used it yet. Try it with a few people before you move anything important to it.

[What makes it different](#what-makes-it-different) · [What you can do](#what-you-can-do) · [Install](#install) · [Good to know](#good-to-know)

## What makes it different

**It belongs to the people in it.** Members' computers connect directly to each other and keep the messages between them. There is no Dawley server in the middle and no Dawley company with a switch to flip.

**You set the rules.** Each community has one owner, who picks the admins and mods and can hand ownership to someone else. Nobody can demote or remove the owner, and nobody outside your community has a say in how it is run.

**No email, no phone number.** To join, people paste an invite code and choose a name.

**Private by design.** Messages, names and files are encrypted, and only members hold the keys. There are no ads.

**You are not tied to one computer.** Link up to ten devices and be the same person on all of them. If you lose them all, 12 words that you wrote down get you back in, along with your role, as long as someone in your community is online.

## What you can do

### Talk in rooms, announce in channels

Everyone can post in a room. Only admins and the owner post in a channel, and members can comment and react. Send pictures and files, reply, edit, pin what matters, and search it all later.

![An announcement channel with a pinned post, reactions and comments](docs/images/channel.png)

### Decide things together

Ask a question with up to 12 answers, set a deadline, or turn it into a quiz. Everyone can see who voted for what.

![A poll about the next workshop, with the results](docs/images/poll.png)

### Keep it a good place to be

Mods can remove a member's post, or ban a member and, if needed, delete everything they posted. Only admins and the owner can lift a ban. You also decide who can invite: just you, your admins too, or everyone.

![The member list, with roles and the options to promote or remove someone](docs/images/members.png)

### And more

- **Several communities in one app.** Own one, join others, and switch with a click.
- **Your own look.** Give the community an icon and yourself a picture. iPhone photos in the HEIC format need to be saved as JPEG first.
- **Automatic clean-up.** Give any room or channel a time limit, and older messages disappear from it.
- **A clean exit.** Anyone who leaves can take down everything they posted.

*The community, people and posts in these pictures are made up.*

## Install

### On a Mac

One download works on both Apple silicon and Intel Macs, with macOS 13 or later.

1. **Download** the newest `.dmg` file at the top of the [releases page](https://github.com/brandenespinoza/dawley/releases).
2. **Install it.** Open the file and drag **Dawley** onto **Applications**.
3. **Open Dawley** from Applications. The first time, macOS says that it could not verify the app. Click **Done**, not **Move to Trash**.
4. **Allow it.** Open **System Settings > Privacy & Security**, scroll down to **Security**, and click **Open Anyway** next to Dawley. The button is there for about an hour after step 3. Confirm, and enter your Mac's password if it asks.

After that, Dawley opens like any other app.

**Why the warning?** Dawley is not registered with Apple, so macOS cannot check who made it. Only go past the warning for a copy that you got from someone you trust. [Apple explains the steps and the risk here](https://support.apple.com/guide/mac-help/open-an-app-by-overriding-security-settings-mh40617/mac).

If macOS asks whether Dawley may find devices on your local network, or whether `bare` may accept incoming connections, click **Allow**. `bare` is the part of Dawley that connects to other members.

**Updates.** Versions after 0.1.2 update themselves: Dawley downloads a new version and offers to restart. To get from 0.1.2 or earlier to a newer version, quit Dawley, drag the new version onto Applications, and choose **Replace**. macOS will probably ask you to allow it again.

### On Linux, or from the source code

You need [Node.js](https://nodejs.org) 22 or later. Choose **Code > Download ZIP** at the top of this page, unpack it, open a terminal in that folder, and run:

```sh
npm install   # only the first time
npm start
```

Windows is untested, and there is no phone app yet.

### Your first five minutes

1. Under **Start a community**, enter a name for it and one for yourself, and choose **Create community**. You are now its owner.
2. Click the **+** beside **Rooms** or **Channels** to add your first one.
3. Click **Save your recovery phrase** and write down the 12 words. They can't be replaced, and anyone who has them can act as you.
4. Open **Members > Invite people > New invite code**, and send the code to a friend. They install Dawley and paste it under **Join a community**.

Stay online while your friend joins, because somebody in the community has to let them in.

### Writing to one person

Open **Members** and click the speech bubble beside a name. Your first message is a request, and the conversation starts once they accept. It belongs to the two of you, not to the community. Private messages can hold text for now.

## Good to know

**Somebody has to be online.** Messages travel between members' computers, so they arrive when someone who has them is connected. Any member can also let their computer keep copies of files for the others, including ones they have not seen: click the community's name and then **Support this community**. For a community that is always reachable, leave a spare computer or small server running as an [always-on member](docs/technical-notes.md#keep-an-always-on-peer-running). It keeps a copy of everything and can read it, so choose a machine you trust.

**Private messages wait too.** If somebody is offline, computers of the owners and admins of their communities hold your message, sealed so that only its recipient can read it. If none of those is online either, it stays on your computer until one of them is.

**It is independent, not unstoppable.** No single company can switch your community off, but a network or a government could still try to block it. Members' computers also find each other through a shared public network.

**It does not hide you.** Computers that connect directly can see each other's internet address.

**Deleting has limits.** Removed posts disappear from everyone's app, but nobody can take back a copy that someone saved. The encrypted original also stays in the stored history, where a member with a modified app could still read it.

**It will change.** A new version may not open communities made with an older one.

## Learn more

The [technical notes](docs/technical-notes.md) cover every feature, the full list of roles and permissions, privacy, known limits, and how the app is built. Dawley is built on [Pear](https://docs.pears.com/p2p/), a set of open-source tools for peer-to-peer apps.

## License

[MIT](LICENSE). Anyone may use, change and share the code, as long as they keep the copyright notice.
