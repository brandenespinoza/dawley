# Peer-to-peer community chat

Community chat for the desktop. There is no chat server: each community lives on its members' devices, built on [Pear's peer-to-peer modules](https://docs.pears.com/p2p/).

## Run it

Needs Node.js 22 or later.

```sh
npm install
npm start
```

Choose **Start a community** to become its owner, then **Members > Invite people** for a code to share.

To try it with two people on one computer, start a second copy with its own storage folder:

```sh
npm start -- --storage /tmp/chat-second
```

## Several communities

You can start and join as many communities as you like. They are listed on the left, with the number of unread messages. Click one to switch to it, or press Command or Ctrl with its number. The **+** below them adds another.

- **You are the same person in all of them.** Your name is the same everywhere, and changing it in one changes it in all. Someone who is in two communities with you can see that you are in both.
- **Everything else is separate:** your role, the members, the rooms, invites, bans and leaving. You can own one community and be banned from another.
- **Each has its own storage and connections**, so erasing one, or a problem in one, does not touch the others.

## Your devices and your recovery phrase

You are one person on all your devices, with the same name, communities, roles and messages, on up to ten devices.

- **Add a device.** On a device you already use, click your name, then **Your devices > Link a device**. Paste the code into **Link this device** on the new one. The code works once and stops working when you close the window. The new device gets all your communities. What you join or create later on one device appears on the others.
- **Save your recovery phrase.** The app asks for this on your first device. The 12 words are the only way back in if you lose every device, and whoever has them can act as you. Once you confirm that you wrote them down, they are erased from the device and cannot be shown again. A lost phrase cannot be replaced.
- **Lose a device.** Sign it out from **Your devices** on another one, which covers all your communities. If you have no other, choose **Use your recovery phrase** on a new device and leave **Sign out all my other devices** on. An owner gets ownership back the same way.

One phrase covers all your communities, also those you join later. It leads to one of them, through a small record on the public network that Hyperswarm uses, which only your phrase can open. A list that only your phrase can open is kept in that community and leads to the others. The list is kept in each of your communities. The network drops the record after two days, so the members' devices keep putting it back. If nobody in the first one is online, or it no longer exists, add an invite code from any other of your communities to your phrase.

Linking needs the device that shows the code to be online. Recovery needs any other device online in each community, such as its always-on peer. A signed-out device keeps what it already received.

## Keep an always-on peer running

Messages travel directly between members, so somebody who has them must be online. Run this on any computer that stays on, such as a small server or a spare machine:

```sh
npm run peer -- --storage ./peer-data --invite <code>
```

It joins as a member named "Always-on peer", keeps a copy of every message and file, and lets invited people in at any hour. After the first run it needs only `--storage`. One peer can serve several communities: give it one `--invite` for each, at the start or later. Make it a mod, so that it can also replace the community key when someone signs out a device while no mod, admin or owner is online. It can read the community's messages, so run it on a machine you trust.

## Roles

| | Owner | Admin | Mod | Member |
| --- | --- | --- | --- | --- |
| Post and make polls in rooms, comment, vote, react, edit and delete own messages | yes | yes | yes | yes |
| Invite people with a temporary code | yes | yes | yes | |
| Make, see and cancel persistent invite codes | yes | yes | | |
| Delete messages and comments by members and mods | yes | yes | yes | |
| Remove and ban members, with or without everything they posted | yes | yes | yes | |
| See the ban list and unban people | yes | yes | | |
| See that a message was removed, and by whom | yes | yes | | |
| Pin in rooms | yes | yes | yes | |
| Post and pin in channels | yes | yes | | |
| Create, edit and delete rooms and channels | yes | yes | | |
| Assign and unassign admins and mods, remove mods and admins | yes | yes | | |
| Transfer ownership | yes | | | |

Nobody can demote or remove the owner. A former owner becomes an admin.

These rules are enforced by every member's copy of the app, in `lib/rules.js`. A modified app can write whatever it likes to its own log, but everyone else ignores what its role does not allow.

## Invite codes

Any number of people can use a code, and codes have no expiry date. There are two kinds:

- **Temporary.** Each community has one at a time. It stops working when a mod, an admin or the owner cancels it, or when anyone is removed. **Invite people** then makes a new one.
- **Persistent.** Admins and the owner can make several, each with a name, under **Invite people**. A persistent code keeps working after people are removed, until an admin or the owner cancels it. Codes are also cancelled when the person who made them is demoted, removed or leaves. An owner who hands over ownership becomes an admin, so theirs stay.

Neither kind lets in someone on the ban list. Any member who is online can let a newcomer in, such as the always-on peer, so a code also works while every admin is offline. The app hides persistent codes from mods and members, but someone with a modified app could read them.

## Moderating posts and people

- **Removing a message** (**Remove This Post** in its menu), your own or somebody else's, erases it for everyone, with its files. It cannot be restored. Admins and the owner see a marker in its place: "REMOVED BY" with the name and role of whoever removed it, or "REMOVED BY USER" if its author did.
- **Removing a channel post** erases its comments too.
- **Removing a person** also bans them from this community. They cannot rejoin with any invite code until an admin or the owner chooses **Unban** in the ban list, below the members. After that they need an invite and come back as an ordinary member.
- **Removing a person** can also delete everything they posted, in every room and channel, with the comments on their channel posts. Their reactions and votes stay, and so do options that they added to other people's polls.
- **Removing everything by someone who is gone** is also possible later, whether they were banned or left by themselves. Admins and the owner find **Remove All (name)'s Posts** in the ban list. Mods, admins and the owner also find it in the menu of any message by that person.
- **Leaving a community** can erase everything you put into it: messages, files, polls, votes and reactions, and options you added to other people's polls with the votes for them. Polls by others that have ended keep their results: your votes still count, without your name, and options you added stay. Admins and the owner see the same markers as for messages that you delete yourself. Your name stays in the community's records.
- A ban recognises a person by their identity, the one behind their recovery phrase. Erasing the community from a device does not change that. There is no central server or sign-up, so **someone who starts over with a new identity and gets a new invite is a new person to the app.** Removing someone cancels the temporary code but not the persistent ones, so cancel those too if you expect that person to try. The ban list is hidden from mods and members by the app only: someone with a modified app could read it.
- A time limit also deletes the markers, on the day that the message would have expired.

To erase your content when you leave, somebody else has to be online. The app waits until another device has received the request before it wipes yours, and tells you if that is still to come. Members who are offline erase their copies when they are next connected.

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
- Removing someone or signing out a device replaces the community key, and removal cancels the temporary invite code. The new key is made by the first mod, admin or owner online. Those devices cannot read anything sent afterwards. They can still see that activity happens, and keep what they already received.
- Deleting a message, or a whole room or channel, removes it from the app, and its files from every member's storage, but nobody can erase a copy that someone saved. The encrypted original of the text also stays in the history that members and the always-on peer store, and someone with a modified app could read it there. This is the same when a time limit deletes a message.
- New members can read past messages.
- Keys are stored unencrypted in the app's data folder, so protect the device itself.

## Known limits

- Link a second device instead of copying the data folder to it. A copied folder corrupts that member's log.
- A device belongs to one person. To use a device that already has communities as somebody else, sign it out or leave those communities first.
- To sign out a device, another of your devices has to be in all the same communities.
- Whoever has one of your devices can join new communities as you, even after you sign it out. They cannot get back into yours.
- Each community has its own connections, so being in very many of them takes more memory and network traffic. This has been tested with a handful.
- One of the owner's devices puts the shared history in its final order. If it is lost for good, everything keeps working, but joining a community with a long history takes longer.
- Files can be up to 100 MB each, ten to a message.
- There are no installers yet; it runs from source.
- Communities made with an earlier version do not open in this version. The app offers to erase them so you can start again.
- Every member must run a version with the same rules. Changing `lib/rules.js` after launch needs a planned upgrade, because peers that disagree on the rules see different histories.

## How it is put together

| Folder | What it does |
| --- | --- |
| `lib/` | `client.js` holds all communities on a device, `account.js` the person, and `community.js` one community: keys, files, connections. `rules.js` is what every member enforces. Runs on Bare and on Node.js, with no desktop code, so an Android app can reuse it. |
| `workers/` | Runs `lib/` in a Bare process beside the window |
| `electron/` | The window, file dialogs and the bridge between the two |
| `renderer/` | The interface: plain HTML, CSS and JavaScript, no build step |
| `bin/peer.js` | The always-on peer |

## The app's name

The name is only in `productName` in `package.json`. Folders, network protocols and keys use neutral names, so changing it breaks nothing.

## Test

```sh
npm test          # rules, encryption, offline delivery, ownership, devices and recovery, with several peers
npm run test:ui   # drives real app windows; on Linux without a screen, prefix with xvfb-run -a
npm run test:ui:communities
npm run test:ui:polls
npm run test:ui:expiry
npm run test:ui:moderation
npm run test:ui:invites
```
