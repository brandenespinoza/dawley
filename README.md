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
- **Automatic clean-up.** Give any room or channel a time limit, and older messages disappear from it.
- **A clean exit.** Anyone who leaves can take down everything they posted.

*The community, people and posts in these pictures are made up.*

## Install

<!-- INSTALLER: once there is a Mac installer to hand out, put its steps here, with how to allow the app the first time it is opened. -->

Dawley currently runs from its source code. Setting it up takes a few steps in Terminal, and after that a single command starts it.

1. **Install Node.js**, version 22 or later, from [nodejs.org](https://nodejs.org).
2. **Download Dawley.** At the top of this page, choose **Code > Download ZIP**, then open the ZIP file to unpack it.
3. **Open Terminal.** Type `cd` and a space, drag the unpacked folder into the window, and press Return.
4. **Set it up.** This is only needed the first time:

   ```sh
   npm install
   ```

5. **Start it.** Use this each time you want to open Dawley, from the same folder:

   ```sh
   npm start
   ```

These steps have been tested on a Mac. The app also runs on Linux. Windows is untested, and there is no phone app yet.

### Your first five minutes

1. Under **Start a community**, enter a name for it and one for yourself, and choose **Create community**. You are now its owner.
2. Click the **+** beside **Rooms** or **Channels** to add your first one.
3. Click **Save your recovery phrase** and write down the 12 words. They can't be replaced, and anyone who has them can act as you.
4. Open **Members > Invite people > New invite code**, and send the code to a friend. They install Dawley and paste it under **Join a community**.

Stay online while your friend joins, because somebody in the community has to let them in.

## Good to know

**Somebody has to be online.** Messages travel between members' computers, so they arrive when someone who has them is connected. For a community that is always reachable, leave a spare computer or small server running as an [always-on member](docs/technical-notes.md#keep-an-always-on-peer-running). It keeps a copy of everything and can read it, so choose a machine you trust.

**It is independent, not unstoppable.** No single company can switch your community off, but a network or a government could still try to block it. Members' computers also find each other through a shared public network.

**It does not hide you.** Computers that connect directly can see each other's internet address.

**Deleting has limits.** Removed posts disappear from everyone's app, but nobody can take back a copy that someone saved. The encrypted original also stays in the stored history, where a member with a modified app could still read it.

**It will change.** A new version may not open communities made with an older one.

## Learn more

The [technical notes](docs/technical-notes.md) cover every feature, the full list of roles and permissions, privacy, known limits, and how the app is built. Dawley is built on [Pear](https://docs.pears.com/p2p/), a set of open-source tools for peer-to-peer apps.
