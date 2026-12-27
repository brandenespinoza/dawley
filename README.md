# Aavant

Peer-to-peer community chat for the desktop. There is no chat server: the community lives on its members' devices, built on [Pear's peer-to-peer modules](https://docs.pears.com/p2p/).

## Run it

Needs Node.js 22 or later.

```sh
npm install
npm start
```

Choose **Start a community** to become its owner, then **Members > Invite people** for a code to share.

To try it with two people on one computer, start a second copy with its own storage folder:

```sh
npm start -- --storage /tmp/aavant-second
```

## Your devices and your recovery phrase

You are one person on all your devices, with the same name, role and messages, on up to ten devices.

- **Add a device.** On a device you already use, click your name, then **Your devices > Link a device**. Paste the code into **Link this device** on the new one. The code works once and stops working when you close the window.
- **Save your recovery phrase.** The app asks for this on your first device. The 24 words are the only way back in if you lose every device, and whoever has them can act as you. Once you confirm that you wrote them down, they are erased from the device and cannot be shown again. A lost phrase cannot be replaced.
- **Lose a device.** Sign it out from **Your devices** on another one. If you have no other, choose **Use your recovery phrase** on a new device and leave **Sign out all my other devices** on. An owner gets ownership back the same way.

Linking needs the device that shows the code to be online. Recovery needs any other device in the community online, such as the always-on peer. A signed-out device keeps what it already received.

## Keep an always-on peer running

Messages travel directly between members, so somebody who has them must be online. Run this on any computer that stays on, such as a small server or a spare machine:

```sh
npm run peer -- --storage ./aavant-peer --invite <code>
```

It joins as a member named "Always-on peer", keeps a copy of every message and file, and lets invited people in at any hour. After the first run it needs only `--storage`. Make it a mod, so that it can also replace the community key when someone signs out a device while no mod, admin or owner is online. It can read the community's messages, so run it on a machine you trust.

## Roles

| | Owner | Admin | Mod | Member |
| --- | --- | --- | --- | --- |
| Post and make polls in rooms, comment, vote, react, edit and delete own messages | yes | yes | yes | yes |
| Invite people | yes | yes | yes | |
| Delete messages and comments by members and mods | yes | yes | yes | |
| Remove members, with or without everything they posted | yes | yes | yes | |
| See, restore and permanently erase what was removed | yes | yes | | |
| Pin in rooms | yes | yes | yes | |
| Post and pin in channels | yes | yes | | |
| Create, edit and delete rooms and channels | yes | yes | | |
| Assign and unassign admins and mods, remove mods and admins | yes | yes | | |
| Transfer ownership | yes | | | |

Nobody can demote or remove the owner. A former owner becomes an admin.

These rules are enforced by every member's copy of the app, in `lib/rules.js`. A modified app can write whatever it likes to its own log, but everyone else ignores what its role does not allow.

## Moderating posts and people

- **Deleting somebody else's message** hides it from members and mods. Admins and the owner still see it in place, marked with who removed it and that person's role at the time. They can **restore** it for everyone or **erase it permanently**.
- **Deleting your own message** erases it at once, for admins too.
- **Deleting a channel post** takes its comments with it. They come back if the post is restored, except those that were removed before it.
- **Removing a person** can also delete everything they posted, in every room and channel, with the comments on their channel posts. Options that they added to other people's polls stay, and can be removed one by one. Afterwards, admins restore or erase the messages one by one.
- A time limit also deletes removed messages, on the same day as it would have otherwise.

The text of a removed message can always be restored. Its files stay on the always-on peer, on the device that they were posted from, and on devices of admins and the owner that had already opened them. Every other device erases them. **Without an always-on peer, a file can be lost before an admin has seen it.** Pictures in removed messages are not shown until an admin asks for them.

Hiding is done by the app: someone with a modified app can still read removed messages, and get their files while a device that holds them is online.

## Polls

Anyone who can post somewhere can make a poll there, with the chart button beside the message box. Polls follow Telegram's:

- Up to 12 options, a description, and a picture or file for the question and a picture for each option.
- Everyone can see who voted for what, in rooms and in channels, as soon as they can see the results.
- One answer or several, votes that can be changed or are final, and a different order of options for each person.
- Options added by others, if the creator allows it. People can take back their own option until somebody else votes for it.
- Quizzes with one or more correct answers and an explanation.
- A time limit of up to 31 days, and results that stay hidden until the end. The creator always sees them, and can end the poll early.
- A list of each room's polls, and a notification to the creator for each vote.

A person has one vote, however many devices they use. Polls cannot be edited after posting. Telegram's anonymous polls, locations, limits by country and statistics graphs are not included, and an option added later cannot have a picture.

The app hides unfinished results and quiz answers, but there is no server to keep them secret. **Someone with a modified app can see both.** They could also backdate a vote to get past a time limit. Ending a poll by hand stops votes from everyone.

## Deleting old content automatically

Each room and channel can have its own time limit, in days, weeks or months of 30 days. Any admin can set, change or remove it when creating or editing the room or channel, and everyone sees it at the top.

- It covers everything: messages, files, polls with their votes, and pinned messages. A channel post takes its comments with it.
- Unlike in Telegram, it also covers what was posted before the limit was set. The app says how many messages that deletes and asks first.
- The time counts from posting. Editing a message or reacting to it does not extend it.
- Making the limit longer or removing it does not bring anything back.

Every app hides expired messages on time by its own clock, and erases their files from its own storage within about an hour, or when it next starts. The always-on peer does the same. An admin's app then deletes the messages from the community's current data. Until one has been online, they are hidden, not deleted. The same goes for the last messages in a room that has gone quiet, until somebody posts again: the time counts only up to the newest message, so that an admin's computer with a wrong clock cannot empty a room for everyone.

The limits of deleting by hand apply here too, see below.

## What privacy means here

- Messages, names and files are encrypted. Only members hold the keys.
- Removing someone or signing out a device replaces the community key, and removal cancels open invites. The new key is made by the first mod, admin or owner online. Those devices cannot read anything sent afterwards. They can still see that activity happens, and keep what they already received.
- Deleting your own message, erasing a removed one, or deleting a whole room or channel removes it from the app, and its files from every member's storage, but nobody can erase a copy that someone saved. The encrypted original of the text also stays in the history that members and the always-on peer store, and someone with a modified app could read it there. This is the same when a time limit deletes a message.
- New members can read past messages.
- Keys are stored unencrypted in the app's data folder, so protect the device itself.

## Known limits

- Link a second device instead of copying the data folder to it. A copied folder corrupts that member's log.
- Someone who is removed or leaves, and is then invited back, joins as a new person.
- One of the owner's devices puts the shared history in its final order. If it is lost for good, everything keeps working, but joining a community with a long history takes longer.
- Files can be up to 100 MB each, ten to a message.
- There are no installers yet; it runs from source.
- Communities made with an earlier version do not open in this version. The app offers to erase them so you can start again.
- Every member must run a version with the same rules. Changing `lib/rules.js` after launch needs a planned upgrade, because peers that disagree on the rules see different histories.

## How it is put together

| Folder | What it does |
| --- | --- |
| `lib/` | The community itself: rules, keys, files, connections. Runs on Bare and on Node.js, with no desktop code, so an Android app can reuse it. |
| `workers/` | Runs `lib/` in a Bare process beside the window |
| `electron/` | The window, file dialogs and the bridge between the two |
| `renderer/` | The interface: plain HTML, CSS and JavaScript, no build step |
| `bin/peer.js` | The always-on peer |

## Test

```sh
npm test          # rules, encryption, offline delivery, ownership, devices and recovery, with several peers
npm run test:ui   # drives real app windows; on Linux without a screen, prefix with xvfb-run -a
npm run test:ui:polls
npm run test:ui:expiry
npm run test:ui:moderation
```
