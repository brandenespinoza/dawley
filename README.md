<div align="center">

<img src="docs/images/logo.svg" width="128" height="128" alt="Dawley logo: a white rat on a red background">

# Dawley

### The platform can't close your community if there is no platform.

</div>

You spend years building a community. Then the rules change. A policy is rewritten, a report is misread, an account is frozen, a service pulls out of your country. Overnight the group is gone, along with every conversation in it and every way to reach your people.

**Dawley is community management for uncertain times.** You get the rooms, channels, polls, roles and moderation tools you'd expect from an app like Telegram, with no company in the middle. Your community runs on its members' own computers, which find each other, connect directly and keep a signed, encrypted history in sync. There is no host to pressure and no account to suspend.

**You run it. Your members carry it. Nobody else gets a vote.**

<div align="center">

**[Download for Mac or Windows](https://github.com/brandenespinoza/dawley/releases/latest)** · [Why it holds up](#built-for-when-things-go-wrong) · [How to install it](#install) · [What it can't do](#straight-talk)

</div>

![A biohacking community in Dawley. The platform closed their old group overnight. Someone asks who can close this one, and the answer is that no company runs it: it lives on the members' own computers.](docs/images/room.png)

> **Dawley is young.** This is an early version, and no real community has relied on it yet. It resists censorship, but it doesn't make you anonymous: members' computers can see each other's internet addresses. If your safety depends on it, read [what it can't do](#straight-talk) first.

## Who it's for

For anyone whose community could lose its home because of someone else's decision:

- **Groups that platforms are nervous about.** Biohackers comparing notes, people running experiments on themselves, coaches with unfashionable ideas. You can follow the law and still be one policy update away from losing everything.
- **Communities in places where services come and go.** When an app leaves a country or gets switched off, the people in it still need each other.
- **Organizers with years at stake.** The members, the history, the files and the trust are worth more than an account that someone else can close.

## Built for when things go wrong

| What happens | On a hosted platform | On Dawley |
| --- | --- | --- |
| A company decides you have to go | Your community is gone | There is no company that can close it |
| The rules change | The platform's rules come first | You write the rules |
| Someone demands your messages from the company | It may have them to hand over | We never have them |
| The service shuts down | You start over | Installed copies keep working |
| The owner's computer dies | It depends on the account | 12 words bring back the owner, while other members are around |

**There is no plug to pull.** Members' computers connect directly to each other and keep the messages between them. There is no Dawley server to seize and no hosting account to close.

**It doesn't depend on us.** If this project disappeared tomorrow, the copies people have installed would not switch off. The code is open, so anyone can pick it up and carry on.

**Outsiders can't read along.** Messages, names and files are encrypted, and only members hold the keys. We couldn't hand over your conversations if we were asked to.

**No phone number, no email.** People join with an invite code and a name they choose. No company keeps a list of your members.

**Lose your computer, keep your community.** The messages also live with your other members. Twelve words that you wrote down bring back your identity and your role, as long as someone in your community is online. If a device is stolen, sign it out from another one, and those words can block it from joining new communities as you.

**Your members can carry the weight.** Anyone can choose **Support this community** to keep copies of its files, so that they stay within reach when whoever posted them is offline. You decide how much space to give. It's off until you turn it on, because you'd be storing files you haven't seen.

![Support this community: a member keeps copies of the community's files and sets how much space they may use](docs/images/copies.png)

## How it works without a server

Take away the server and you have to replace everything it did: finding people, delivering messages, keeping order, enforcing the rules. Dawley does all of that on your members' computers, using [Pear](https://docs.pears.com/p2p/), an open-source peer-to-peer stack.

- **Computers that find each other.** Your community has an address on a distributed network, not on a company's website. Members look each other up there, then connect computer to computer. Dawley works its way through most home routers by itself, with nothing to set up.
- **Two layers of encryption.** Every connection is encrypted from end to end. Inside it, messages, names and files are encrypted again with a key that only your members hold.
- **History that nobody can quietly rewrite.** Each device adds to its own signed, append-only log. You can catch up from any member who has it, because a message changed along the way no longer matches its signature.
- **One conversation, no referee.** Dawley weaves all those logs into a single timeline that every member's app works out for itself. Lose your connection, keep writing, and your messages fall into place when you're back.
- **Rules that run everywhere.** Every member's app checks every action against the same rules. If someone hacks their copy to post in a channel or ban an admin, everyone else's app simply ignores it.
- **Locks that change.** When someone is banned, the community switches to a new key. They can't read anything sent under it.
- **Updates that can't be swapped.** The Mac and Windows apps only install a new version signed with Dawley's release key. Breaking into the download page isn't enough.

## Freedom needs good management

Censorship-resistant doesn't mean anything goes. A community with no moderation gets taken over by whoever shouts loudest or sells hardest. In Dawley, the people who run a community are the ones who moderate it, and they have real tools to do it.

- **A clear chain of command.** One owner, with admins and mods they trust. Nobody can demote or remove the owner, and the owner can hand the community to someone else.
- **Every member can raise a flag.** Reporting a post or comment alerts the people who can remove it, and hides it right away for whoever reported it.
- **Posts that break your rules come down for everyone.** Mods can remove a member's post, and its files are erased from members' devices too.
- **Bans that stick to the person.** Mods can ban a member and delete everything they posted. No invite code lets that identity back in until an admin or the owner says so.
- **You hold the door.** Decide who can invite: just you, your admins too, or everyone.

![Someone is selling unlabeled miracle vials, and two members reported it. The owner can dismiss the report or remove the post.](docs/images/reports.png)

With that control comes responsibility. The law still applies to you and your members, and no platform is cleaning up behind you. Reports go to your own team, not to the makers of Dawley or to any authority.

## Everything a community needs

### Rooms for talking, channels for announcing

Everyone can post in a room. Only admins and the owner post in a channel, and members can react and comment. Share pictures and files, reply, edit, pin what matters, and search it all later.

Sort them into sections with names of your own, so that a big community stays easy to navigate. And when someone asks for that one study from last month, every room lists its pictures, files and links in one place.

### See it, hear it, read it, right there

A form check, a guided session, a study worth reading: open it without leaving the conversation. Pictures and videos fill the whole window. Audio files play in the message, and keep playing while you read another room. Links show a small preview, so people know what they're clicking.

![A room in Dawley with a video of a squat, an audio track that plays in the message, and a link with a preview of the page](docs/images/media.png)

### One look, and you're caught up

Click the rat, and Home shows what's new in all your communities and private messages. What needs you comes first: message requests, polls you haven't voted in, and reports you can act on. Answer what matters, mark the rest as read, and get on with your day.

![Home: a message request, a reported message and a poll wait at the top, with new messages from three fitness and biohacking communities below](docs/images/home.png)

### A place that feels like yours

Give your community an icon and a banner across the top. People add a picture and a few words about themselves, so a name in the chat becomes a person. Click it to see who they are, what they've shared here, and which communities you have in common.

![A profile card: a picture, a role, a few words about the person, and the files they shared in this community](docs/images/profile.png)

### Polls that settle things

Which experiment comes next? Ask with up to 12 answers, set a deadline, or turn it into a quiz. Everyone can see who voted for what.

### Private messages, just between two people

Write to anyone you share a community with. Your first message is a request, and they choose whether to accept, decline or block. The conversation belongs to the two of you, not to the community, so it goes on even if one of you leaves.

If the other person is offline, your message can wait on the computers of owners and admins, in a community you share or another one they belong to. It's sealed so that only its recipient can read it. Pictures and files, up to 20 MB each, take no detours: once your request is accepted, they go straight from your computer to the other person's.

![A private conversation in dark mode, with a file that has been delivered](docs/images/private.png)

### And the rest

- **Several communities in one app.** Own one, join others, and be the same person in all of them.
- **Up to ten devices each.** Link another computer with a one-time code.
- **Messages that clean up after themselves.** Give any room or channel a time limit.
- **A clean exit.** Anyone who leaves can take down everything they posted.
- **Light or dark.** It follows your computer, or you pick with one click.
- **No ads.**

*The communities, people and posts in these pictures are made up. Nothing in them is health advice.*

## Install

### On a Mac

One download works on both Apple silicon and Intel Macs, with macOS 13 or later.

1. **Download** the `.dmg` file from the [latest release](https://github.com/brandenespinoza/dawley/releases/latest).
2. **Install it.** Open the file and drag **Dawley** onto **Applications**.
3. **Open Dawley** from Applications. The first time, macOS says that it could not verify the app. Click **Done**, not **Move to Trash**.
4. **Allow it.** Open **System Settings > Privacy & Security**, scroll down to **Security**, and click **Open Anyway** next to Dawley. The button is there for about an hour after step 3. Confirm, and enter your Mac's password if it asks.

After that, Dawley opens like any other app.

**Why the warning?** Dawley is not registered with Apple, so macOS cannot check who made it. Only go past the warning for a copy that you got from someone you trust. [Apple explains the steps and the risk here](https://support.apple.com/guide/mac-help/open-an-app-by-overriding-security-settings-mh40617/mac).

If macOS asks whether Dawley may find devices on your local network, or whether `bare` may accept incoming connections, click **Allow**. `bare` is the part of Dawley that connects to other members.

**Updates.** Versions after 0.1.2 update themselves: Dawley downloads a new version and offers to restart. To get from 0.1.2 or earlier to a newer version, quit Dawley, drag the new version onto Applications, and choose **Replace**. macOS will probably ask you to allow it again.

### On Windows

One download works on Intel, AMD and Arm PCs, with Windows 10 or 11 (64-bit).

1. **Download** the `.exe` file from the [latest release](https://github.com/brandenespinoza/dawley/releases/latest). If your browser holds it back because few people have downloaded it, choose to keep it.
2. **Open it.** Windows may say **Windows protected your PC**. Click **More info**, then **Run anyway**.
3. **Wait a moment.** It installs without any questions, puts Dawley on your desktop and in the Start menu, and opens it.
4. **Allow `bare`** when the Windows firewall asks about it. `bare` is the part of Dawley that connects to other members.

**Why the warning?** Dawley has no certificate from a company that Microsoft trusts, so Windows can't check who made it. Only go past the warning for a copy that you got from someone you trust. [Microsoft explains the warning here](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation). If **Smart App Control** is on, Windows 11 may not let you open Dawley at all.

**Updates.** Dawley downloads a new version by itself and offers to restart. If you uninstall it, your communities stay on your computer in case you come back.

### On Linux, or from the source code

You need [Node.js](https://nodejs.org) 22 or later. Choose **Code > Download ZIP** at the top of this page, unpack it, open a terminal in that folder, and run:

```sh
npm install   # only the first time
npm start
```

There is no phone app yet.

### Start your community in five minutes

1. Under **Start a community**, enter a name for it and one for yourself, and choose **Create community**. You are now its owner.
2. Click the **+** beside **Rooms** or **Channels** to add your first one.
3. Click **Save your recovery phrase** and write down the 12 words. They can't be replaced, and anyone who has them can act as you.
4. Open **Members > Invite people > New invite code**, and send the code to a friend. They install Dawley and paste it under **Join a community**.

Stay online while your friend joins, because somebody in the community has to let them in.

## Straight talk

When things are uncertain, you need to know exactly what you're relying on. Here is what Dawley can't do.

- **It resists censorship. It isn't immune to it.** No single company can switch your community off, but a network or a government could still try to block the connections. Members' computers also find each other through a shared public network that this project doesn't run.
- **It doesn't make you anonymous.** Computers that connect directly can see each other's internet address. If being identified would put you in danger, don't rely on Dawley.
- **Link previews contact the website.** It sees your internet address when you write a message with a link. You can turn previews off in the menu under your name.
- **Somebody has to be online.** Messages arrive when a member who has them is connected. To stay reachable around the clock, run an [always-on member](docs/technical-notes.md#keep-an-always-on-peer-running) on a spare computer or small server. It can read everything, so choose a machine you trust.
- **Files in private messages need you both online.** They wait only on the sender's computer, so you have to be online at the same time at some point. If two networks never allow a direct connection, the text arrives but the files don't.
- **Private messages leave traces.** The computers that hold one for you can't read it, but they can see who it is for, when it was sent, and internet addresses. Nobody can moderate private messages. **Report** blocks the sender and points to the [CyberTipline](https://report.cybertip.org), where you can report the sexual abuse of a child.
- **Deleting has limits.** A removed post disappears from everyone's app, but nobody can take back a copy that someone saved. The encrypted original also stays in the stored history, where a member with a modified app could still read it.
- **Someone who starts over is a new person.** A banned member could come back with a new identity, if somebody gives them an invite code.
- **Protect your computer.** Your keys are stored on it without extra encryption, so anyone who gets into it could read your communities and act as you.
- **It's an early version, and neither Apple nor Microsoft has checked it.** Nobody outside the project has reviewed its security either. macOS and Windows warn you the first time you open it.
- **Downloads and updates come from GitHub.** If GitHub removed them, installed copies would keep working, but new versions would have to reach people another way.
- **It will change.** A new version may not open communities made with an older one.

## Learn more

The [technical notes](docs/technical-notes.md) cover every feature, the full list of roles and permissions, privacy, known limits, and how the app is built.

## License

[MIT](LICENSE). Anyone may use, change and share the code, as long as they keep the copyright notice.
