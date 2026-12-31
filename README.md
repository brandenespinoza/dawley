<div align="center">

<img src="docs/images/logo.svg" width="112" height="112" alt="Dawley logo: a white rat on a red background">

# Dawley

### The One Where the Suits Lose

Rooms, channels, polls and moderation for communities that keep getting kicked out of places.<br>
No company in the middle. No server to seize. No Kevin from Trust & Safety.

**[⬇️ Download for Mac or Windows](https://github.com/brandenespinoza/dawley/releases/latest)** · [Features](#what-you-get) · [Install](#install) · [Self-host](#keep-a-peer-awake) · [Docs](docs/technical-notes.md)

</div>

![A biohacking community in Dawley. Its old group was closed overnight. Someone asks who can close this one, and the answer is that no company runs it.](docs/images/community.png)

You spend years building a community. Then someone you've never met updates a policy you've never read, and on Tuesday it's gone.

Dawley runs on your members' own computers. They find each other, connect directly and keep the whole conversation in sync. To shut your community down, a company would first have to be involved.

[Privacy isn't perfect](docs/technical-notes.md#what-dawley-cant-do), but you won't be deplatformed.

## Them vs. the rat

| What happens | 👔 A hosted platform | 🐀 Dawley |
| --- | --- | --- |
| The rules change | You get an email. Maybe. | You wrote the rules |
| Someone reports your group | A stranger decides over lunch | Your own mods decide |
| Someone demands your messages | The company has a copy | We have a rat logo and no copy |
| The company shuts down | "Thank you for being part of our journey" | Installed copies keep working |
| Your laptop goes in the lake | Hope you remember that password | 12 words bring you back, if someone in your community is online |
| Signing up | Phone, email, birthday, first pet | An invite code and a name |

## What you get

| | Feature | What it does |
| --- | --- | --- |
| 💬 | **Rooms** | Everybody talks. Replies, reactions, mentions, forwards, edits, pins, search. |
| 📣 | **Channels** | Only admins and the owner post. Members react, and comment right below. |
| 📊 | **Polls and quizzes** | Up to 12 answers, deadlines, and everyone can see who voted for burpees. |
| 🖼️ | **Pictures, video, audio, links** | They open and play right in the chat. Big photos shrink before they're sent, iPhone ones included. |
| 🗂️ | **Sections and file lists** | Find that one study from last month without scrolling to last month. |
| 🔒 | **Private messages** | One to one, encrypted, and only after the other person says yes. You can also turn them off. |
| ✋ | **Block** | You two never existed to each other. Doesn't work on your mods, nice try. |
| 🏠 | **Home** | Everything new in all your communities. Click the rat. |
| 🎨 | **Your own look** | Icon, banner, profiles, light and dark mode. |
| 👥 | **Several communities** | Run one, join others, be the same person in all of them. |
| 💻 | **Up to ten devices** | Mac, Windows and Linux, linked with a one-time code. |
| ⏳ | **Auto-delete** | Give a room a time limit. Some conversations should age like milk. |
| 💾 | **Shared storage** | Members can donate disk space, so files stay around when their sender doesn't. |
| 🚫 | **Ads** | None. We looked everywhere. |

![A second community, Kettlebell Dawn, in dark mode, with a photo of a gym and a poll about what to train first](docs/images/poll.png)

## Who's in charge

You are. No suits doesn't mean no rules, because a group without moderators belongs to whoever sells the most supplements.

| | 👑 Owner | 🛡️ Admin | 🧹 Mod | 🙂 Member |
| --- | :---: | :---: | :---: | :---: |
| Chat, vote, react, make polls | ✅ | ✅ | ✅ | ✅ |
| Remove members' posts and ban members | ✅ | ✅ | ✅ | |
| Unban people | ✅ | ✅ | | |
| Manage rooms, post in channels | ✅ | ✅ | | |
| Appoint admins and mods | ✅ | ✅ | | |
| Hand over the crown, or burn down the castle | ✅ | | | |

Nobody can demote the owner. Anyone can report a post, and it goes to your team, not to a headquarters. You also choose who can invite people. [All the permissions](docs/technical-notes.md#roles).

## How it works without a server

| A server's job | Who does it here |
| --- | --- |
| 🔎 Finding people | Members look each other up on a distributed network, then connect directly |
| 📬 Delivering messages | Any member who has them passes them on |
| 🔐 Keeping outsiders out | Everything is encrypted, and only members hold the keys |
| ✍️ Keeping people honest | Messages are signed, so nobody can quietly rewrite one |
| ⚖️ Enforcing the rules | Every member's app checks them. Hack yours to make yourself admin, and everyone else's ignores you. |

It's built on [Pear](https://docs.pears.com/p2p/), an open-source peer-to-peer stack.

## Install

| | You need | You download |
| --- | --- | --- |
| 🍎 **Mac** | macOS 13 or later, Apple silicon or Intel | the [`.dmg` file](https://github.com/brandenespinoza/dawley/releases/latest) |
| 🪟 **Windows** | 64-bit Windows 10 or 11, on Intel, AMD or Arm | the [`.exe` file](https://github.com/brandenespinoza/dawley/releases/latest) |
| 🐧 **Linux** | [Node.js](https://nodejs.org) 22 or later | the source code |

Apple and Microsoft will both warn you about Dawley, because we haven't bought their certificates. Only click past that for a copy you got from this page.

### 🍎 Mac

1. Open the `.dmg` and drag **Dawley** onto **Applications**.
2. Open Dawley. When macOS says it could not verify the app, click **Done**, not **Move to Trash**.
3. Within an hour, go to **System Settings > Privacy & Security**, scroll down to **Security**, and click **Open Anyway**. [Apple's own instructions](https://support.apple.com/guide/mac-help/open-an-app-by-overriding-security-settings-mh40617/mac).
4. If macOS asks about your local network or about `bare`, click **Allow**. `bare` is the part that talks to other members.

### 🪟 Windows

1. Open the `.exe`. If your browser holds it back, choose to keep it.
2. If you see **Windows protected your PC**, click **More info**, then **Run anyway**. [What that warning means](https://learn.microsoft.com/en-us/windows/apps/package-and-deploy/smartscreen-reputation).
3. Wait a moment. It installs without questions, adds itself to your desktop and Start menu, and opens.
4. If the firewall asks about `bare`, click **Allow**. `bare` is the part that talks to other members.

If **Smart App Control** is on, Windows 11 may refuse to open Dawley at all.

### 🐧 Linux, or from the source

Choose **Code > Download ZIP** above, unpack it, and run this in that folder:

```sh
npm install   # only the first time
npm start
```

On Mac and Windows, Dawley updates itself. From source, download it again. There is no phone app yet.

## Start a community

1. Under **Start a community**, name it, name yourself, and click **Create community**. Congratulations, you're the management now.
2. Click **+** beside **Rooms** or **Channels** to add your first one.
3. Click **Save your recovery phrase** and write down the 12 words. On paper. Nobody can reset them for you, and whoever has them can be you.
4. Go to **Members > Invite people > New invite code** and send the code to a friend. Stay online while they join.

## Keep a peer awake

Messages arrive when someone who has them is online. For a small group that sleeps at night, put an always-on peer on a spare computer or small server. With [Node.js](https://nodejs.org) 22 or later and the source code:

```sh
npm install
npm run peer -- --storage ./peer-data --invite <code>
```

| | |
| --- | --- |
| 📥 **It keeps** | every message and file of the community |
| 🚪 **It lets in** | people with an invite code, at any hour |
| 🏘️ **It serves** | several communities, with one `--invite` for each |
| 👀 **It can read** | everything the community posts, so use a machine you trust |

It's a member that never sleeps, not a server: if it dies, your community doesn't. [More about it](docs/technical-notes.md#keep-an-always-on-peer-running).

## Why "Dawley"?

Biohackers call their own bodies "my rat". Platforms kept throwing them out of the lab. So this is named after one of the most famous lab rats of all, the Sprague Dawley, and the rats got their own building.

## The fine print

- 📖 [Technical notes](docs/technical-notes.md): every feature, every rule, and [what Dawley can't do](docs/technical-notes.md#what-dawley-cant-do).
- 🐛 Something broke? [Tell us](https://github.com/brandenespinoza/dawley/issues).
- 📸 The communities and people in the pictures are made up. The [photos](docs/images/CREDITS.md) are real. None of it is health advice.
- 📄 [MIT license](LICENSE). Use it, change it, share it.
