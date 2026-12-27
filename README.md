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
| Remove members | yes | yes | yes | |
| Pin in rooms | yes | yes | yes | |
| Post and pin in channels | yes | yes | | |
| Create, edit and delete rooms and channels | yes | yes | | |
| Assign and unassign admins and mods, remove mods and admins | yes | yes | | |
| Transfer ownership | yes | | | |

Nobody can demote or remove the owner. A former owner becomes an admin.

These rules are enforced by every member's copy of the app, in `lib/rules.js`. A modified app can write whatever it likes to its own log, but everyone else ignores what its role does not allow.

## Polls

Anyone who can post somewhere can make a poll there, with the chart button beside the message box. Polls follow Telegram's:

- Up to 12 options, a description, and a picture or file for the question and a picture for each option.
- Anonymous or showing who voted. Channel polls are always anonymous.
- One answer or several, votes that can be changed or are final, and a different order of options for each person.
- Options added by others, in polls that show who voted. People can take back their own option until somebody else votes for it.
- Quizzes with one or more correct answers and an explanation.
- A time limit of up to 31 days, and results that stay hidden until the end. The creator always sees them, and can end the poll early.
- A list of each room's polls, and a notification to the creator for each vote in a poll that shows who voted.

A person has one vote, however many devices they use. Polls cannot be edited after posting. Telegram's locations, limits by country and statistics graphs are not included, and an option added later cannot have a picture.

The app hides anonymous votes, unfinished results and quiz answers, but there is no server to keep them secret. **Someone with a modified app can see all of them.** They could also backdate a vote to get past a time limit. Ending a poll by hand stops votes from everyone.

## What privacy means here

- Messages, names and files are encrypted. Only members hold the keys.
- Removing someone or signing out a device replaces the community key, and removal cancels open invites. The new key is made by the first mod, admin or owner online. Those devices cannot read anything sent afterwards. They can still see that activity happens, and keep what they already received.
- Deleting a message removes it from the app, and its files from every member's storage, but nobody can erase a copy that someone saved. The encrypted original also stays in the history that members store.
- New members can read past messages.
- Keys are stored unencrypted in the app's data folder, so protect the device itself.

## Known limits

- Link a second device instead of copying the data folder to it. A copied folder corrupts that member's log.
- Someone who is removed or leaves, and is then invited back, joins as a new person.
- One of the owner's devices puts the shared history in its final order. If it is lost for good, everything keeps working, but joining a community with a long history takes longer.
- Files can be up to 100 MB each, ten to a message.
- There are no installers yet; it runs from source.
- Communities made before devices and recovery phrases existed do not open in this version. The app offers to erase them so you can start again.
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
```
