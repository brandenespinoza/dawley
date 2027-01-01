# Technical notes

How the app works in detail: every feature, its rules and its limits. For an introduction, see the [README](../README.md).

There is no chat server. Each community lives on its members' devices, built on [Pear's peer-to-peer modules](https://docs.pears.com/p2p/).

## Run it

Needs Node.js 22 or later.

```sh
npm install
npm start
```

Choose **Start a community** to become its owner, then **Members > Invite people > New invite code** for a code to share.

To try it with two people on one computer, start a second copy with its own storage folder:

```sh
npm start -- --storage /tmp/chat-second
```

To look around without anybody else, open an invented community with `npm run demo`. It uses a network of its own on your computer, so an installed Dawley is not affected, and erases its data when you quit it.

## Several communities

You can start and join as many communities as you like. They are listed on the left, with the number of unread messages. Click one to switch to it, or press Command or Ctrl with its number. The **+** below them adds another.

- **You are the same person in all of them.** Your name and picture are the same everywhere, and changing them in one changes them in all. Someone who is in two communities with you can see that you are in both.
- **Everything else is separate:** your role, the members, the rooms, invites, bans and leaving. You can own one community and be banned from another.
- **Each has its own storage and connections**, so erasing one, or a problem in one, does not touch the others.

## Your devices and your recovery phrase

You are one person on all your devices, with the same name, communities, roles and messages, on up to ten devices.

- **Add a device.** On a device you already use, click your name, then **Your devices > Link a device**. Paste the code into **Link this device** on the new one. The code works once and stops working when you close the window. The new device gets all your communities. What you join or create later on one device appears on the others.
- **Save your recovery phrase.** The app asks for this on your first device. The 12 words are the only way back in if you lose every device, and whoever has them can act as you. Once you confirm that you wrote them down, they are erased from the device and cannot be shown again. A lost phrase cannot be replaced.
- **Lose a device.** Sign it out from **Your devices** on another one, which covers all your communities. If you have no other, choose **Use your recovery phrase** on a new device and leave **Sign out all my other devices** on. An owner gets ownership back the same way.
- **Block a lost or stolen device.** Signing out covers the communities you are in. New ones, and people you have not written to yet, can't know about it. So **Your devices** then offers to block the device with your 12 words. A recovery that signs out your other devices blocks them by itself.

One phrase covers all your communities, also those you join later. It leads to one of them, through a small record on the public network that Hyperswarm uses, which only your phrase can open. A list that only your phrase can open is kept in that community and leads to the others. The list is kept in each of your communities. The network drops the record after two days, so the members' devices keep putting it back. If nobody in the first one is online, or it no longer exists, add an invite code from any other of your communities to your phrase.

Blocking adds a short mark for each of the signed-out devices to that record on the network, for everyone to read. Only the phrase can sign the record, so the device itself can't undo it, or block your others. Whoever lets somebody into a community looks at it first, and so does the app before the first private message from or to somebody. A device that a blocked one vouched for is refused too. Your other devices get new proof that they are yours. The record has room for the last 25 devices.

Linking needs the device that shows the code to be online. Recovery needs any other device online in each community, such as its always-on peer. A signed-out device keeps what it already received.

## Files, and copies for others

Files are not sent to everyone at once. The sender's computer has them, and so does every computer where somebody opened them. To keep files in reach while the sender is offline, any member can let their computer copy files that nobody opened there yet, and pass them on while the app is open. This is off until they turn it on, for each computer and community separately, because they would be storing files that they have not seen. The app says so. Copies are made in the background, at no more than about 500 KB a second for all communities together. Opening a file is not slowed down.

**Community menu > Support this community** has the switch, and a slider for how much space all files of the community may take on this computer: from 1 GB to unlimited, and 5 GB at first. That includes files the person opened or sent. The newest files that fit are kept, and the oldest dropped first. Opening an old file makes it count as new. The person's own files are never dropped, because nobody else may have them, and neither is one that was opened within the last hour. A bar above the slider shows the person's own files, those from others and what is free, with the whole bar as the limit. For unlimited, it is what the disk has left. The bar follows the slider, but nothing changes until the person lets go, and confirms if files have to go.

When something does not fit, the app says so once, and again after the limit was changed. Copying stops while less than 2 GB of the disk are free.

Turning the switch off erases the copies, but not what the person opened or sent. The limit still applies to those. A dropped file downloads again when somebody opens it, if someone who has it is online.

Space is counted in steps of 64 KB for each file. Uploads have no limit of their own. Pictures of people and communities, banners included, are not counted. They take up to 256 KB each.

## Keep an always-on peer running

Messages travel directly between members, so somebody who has them must be online. Run this on any computer that stays on, such as a small server or a spare machine:

```sh
npm run peer -- --storage ./peer-data --invite <code>
```

It joins as a member named "Always-on peer", keeps a copy of every message and file, and lets invited people in at any hour. After the first run it needs only `--storage`. One peer can serve several communities: give it one `--invite` for each, at the start or later. Make it a mod, so that it can also replace the community key when someone signs out a device while no mod, admin or owner is online. It can read the community's messages, so run it on a machine you trust.

## Home

The rat at the top left opens Home: what is new and what waits for you, in all communities and in private. The list on the left narrows it to one community or to private messages. "Waiting for you" has message requests, messages that mention you, reports that you can act on, and open polls by others that you have not voted in. A poll without an end is left out after two weeks. Below that are the rooms and conversations with new messages, and the last post of each channel. Home stores nothing of its own. It is drawn from what the other screens use (`renderer/home.js`).

**What counts as read.** A message counts as read once it has been on screen in the window that you are using, not when its room is opened. New messages that come in while you read further up stay new. Each room has one position, so everything above the furthest message that you saw counts as read too, also what you skipped with the arrow to the newest message. "Mark all as read" covers what Home showed when you clicked it, and nothing that came later.

**Where new messages start.** A room, a channel or a private conversation opens at a line that says "Unread messages", with a little of what you read before above it. The line stays there while the place is open, also when more arrives, and goes when you come back with nothing new. Without anything new, a place opens at its newest message. It also does in two other cases: if all that is new was written before you joined, and if the first new message is more than 1,000 messages back. The round button with an arrow leads to the newest message, and shows how many are still new.

**Muting.** The bell above a room, a channel or a private conversation mutes it for an hour, for a day, or until you unmute it. For a whole community, use its menu. A muted place sends no notifications and doesn't count in the number on the app's icon, and its own count turns gray. Home leaves it out, unless you pick the muted community in the list. Votes in your own polls there are silent too. Reports still alert the people who can act on them. Messages that mention you still show on Home and beside the name of the room, without a notification.

It goes to all your devices, sealed like a private message to yourself, and nobody else is told (`mute` in `lib/letters.js`). A device with a version before 0.4.0 ignores it, and gets it once it is updated.

**On your other devices.** How far you have read in each room goes to your other devices. That works like private messages between them (see below), with one difference: if the other device is offline, the computer of any member of one of your communities can hold it, not only those of owners and admins. The two devices never have to be on at the same time, as long as another member is online with each of them. If nobody is, it waits until your devices are online together. The furthest position counts, so nothing becomes new again.

A member's computer holds only one small sealed letter from each of your devices to each other one, for 30 days at most, and the next one takes its place. It takes such a letter only between two devices of the same person, and never private messages. It can't read it, but it can see that your devices exchange something and when. The community's rules and history are not involved. Versions before 0.2.1 refuse to hold these letters, and the app then asks the next member.

A device takes over a position only once the message it stands for has arrived there. What is stored is how many messages there were up to that one, so a message that somebody wrote offline, and that ends up between older ones, still counts as new.

## Private messages

Two people who share a community can write to each other outside of it. The first message is a request. The other person accepts, declines or blocks, and is the only one who learns of a decline. Someone who was declined or got no answer can ask again after 90 days. A conversation goes on when somebody leaves or is banned from the community, and nobody can moderate it. There is no **Report** here, because nobody could act on it. **Block** takes its place.

**Who can message you privately** is in the panel that opens from your name. It holds for all your communities and devices:

- **Anyone** in your communities, with a request first. This is the default.
- **Nobody.** This turns private messages off, for you too. Your conversations are hidden on your devices, not deleted, and come back when you change it. The app of everyone you have a conversation with is told that you don't accept private messages. Somebody who never wrote to you is told when they first try. Nothing about it is in your profile or in a community. A message that was already on its way, or that comes from a version before 0.4.1, stays with its sender and arrives once you turn them on again. Blocks and messages that somebody takes back still come through.

Versions before 0.4.1 could turn off only the requests. Whoever did that keeps it until they choose one of the two.

Messages can be answered, edited, reacted to and deleted, for both people. Deleting a conversation erases it on the person's own devices, and if they choose so, also takes back what they wrote. That happens once the other person's devices are online, and copies that they made stay with them. "Delivered" means that one of the other person's devices has the message. Nobody is told whether it was read. A message can bring up to 10 pictures and files of up to 20 MB each, once the other person has accepted the request.

**How a message gets there.** The sender's app tries these in order:

1. Directly, if one of the recipient's devices is online.
2. Through computers of owners and admins in the communities that both people are in.
3. Through computers of owners and admins in the recipient's other communities. Contacts tell each other which computers those are.

Up to three of those computers get a copy, because any of them can go offline. They need nothing turned on, only the app running. Each holds at most 200 MB in total, 10 MB for one recipient, and nothing for longer than 30 days, and erases a message once its recipient has it. If none of them is online, the message stays with the sender until one is. An always-on peer does this too once it is made an admin.

**Files wait with their sender.** Only the text goes through other computers. A file goes straight from one person's device to the other's, encrypted, so both have to be online at some point. Until then the message says that the file is still to come. A transfer that is cut off goes on where it stopped, and someone's own devices also get files from each other. Files arrive by themselves up to 1 GB for each conversation, newest first. Older ones have a download button. Nothing arrives by itself that would leave less than 2 GB free on the disk. Files are stored encrypted, and erased together with their message (`lib/parcels.js`).

**Who can see what.** Messages are encrypted for each of the recipient's devices, and signed by the device that wrote them. A computer that holds one can't read it, but it can see from which device it came, for which one it is, when, about how long it is, and the internet address of both. A direct connection shows both people each other's address. Contacts learn which computers belong to owners and admins of each other's communities, but not which communities.

**How it works.** Each device has a key pair, whose public key is its address (`lib/account.js`). A conversation is a set of small signed events, such as a message or an edit (`lib/letters.js`), which each device puts together by itself (`lib/chats.js`), so it does not matter in what order they arrive. `lib/post.js` carries them in sealed letters over connections of its own, and `lib/keeper.js` holds letters for others. The community's rules and history are not involved, so nothing about private messages is stored in them.

**Limits.**
- If two people's networks never let them connect directly, they get each other's messages, but not files.
- Whoever deletes a conversation before a file of theirs has arrived takes the file with it.
- Someone who recovers with their 12 words gets old conversations back only from their own other devices, if those are not signed out. Contacts who share no community with them any more don't find the new device, until it writes to them.
- A stolen device can read the conversations on it and those that still arrive, until it is signed out.
- Messages are not protected against someone who takes a device's key and has recorded its traffic before.

## Roles

| | Owner | Admin | Mod | Member |
| --- | --- | --- | --- | --- |
| Post and make polls in rooms, vote, react, edit and delete own messages | yes | yes | yes | yes |
| Make invite codes, and manage their own | yes | unless turned off | if turned on | if turned on |
| Rename the community, set or remove its icon and banner, turn User Invite Codes on or off | yes | yes | | |
| Turn Admin Invite Codes on or off | yes | | | |
| Delete messages by members and mods | yes | yes | yes | |
| Report messages that they cannot delete | | yes | yes | yes |
| Review reports about messages that they can delete | yes | yes | yes | |
| Remove and ban members, with or without everything they posted | yes | yes | yes | |
| Remove the picture and text of someone whose role is not above theirs | yes | yes | yes | |
| See the ban list and unban people | yes | yes | | |
| See that a message was removed, and by whom | yes | yes | | |
| Pin in rooms | yes | yes | yes | |
| Post and pin in channels | yes | yes | | |
| Create, edit, move and delete rooms and channels | yes | yes | | |
| Assign and unassign admins and mods, remove mods and admins | yes | yes | | |
| Transfer ownership, delete the community | yes | | | |

Nobody can demote or remove the owner. A former owner becomes an admin. An owner who wants to leave hands the community over first, or deletes it.

These rules are enforced by every member's copy of the app, in `lib/rules.js`. A modified app can write whatever it likes to its own log, but everyone else ignores what its role does not allow.

## Invite codes

The owner can always invite people. Whether admins, mods and members can depends on two settings, see below. Under **Invite people** each person sees their own codes, and can create one with a label, copy it, change its label, or delete it.

- A code has no expiry date, and any number of people can use it. It works until it is deleted.
- Removing or banning someone who joined with a code does not affect the code. No code lets in someone on the ban list.
- A person's codes stop working when they are removed or leave, and an admin's also when they are demoted. Nobody else sees or manages them.
- When ownership is transferred, the former owner's codes keep working. They move to the new owner's list.
- Any member who is online can let a newcomer in, such as the always-on peer, so a code also works while every admin is offline.
- A member who was offline when a code was deleted can still let somebody in with it, until they connect to someone who knows. The community then usually does not accept the newcomer, who can have read messages in between.
- In versions up to 0.4.1, rarely, members' apps still accept a deleted code. Later versions refuse it, but until everybody in the community has one, a member with an older version can let somebody in with such a code. Once the owner has version 0.4.3, the community's rules refuse it too.

The app hides codes from everybody else, but someone with a modified app could read them.

### Who can invite

Admins and the owner find these switches under **Community settings**, in the menu of the community's name.

| | Who can change it | In a new community |
| --- | --- | --- |
| **Admin Invite Codes** | only the owner, and nobody else sees it | on |
| **User Invite Codes**, for mods and members | admins and the owner | off |

- While a switch is on, those people can make and manage codes of their own.
- Turning it off deletes all their codes for good. The app asks first, if there are any. Turning it on again does not bring any back.
- The switches are independent, and the owner's codes are never affected.
- What counts is the role that someone has at that moment. If a member becomes an admin, their codes are an admin's codes from then on. If Admin Invite Codes is off by then, they stop working.

## The list of rooms and channels

Rooms and channels are in one list, in the same order for everybody. Their icons tell them apart.

- The owner and admins **drag** a room or a channel to another place in it. The others make way, so the list shows what it will be before one lets go. With a finger, hold it for a moment first. Escape puts it back. There is no other way to move them.
- **+ Add** below the last one makes a room or a channel. It comes last, and new messages don't move anything.
- Up to version 0.4.1 there were sections with names of their own. Newer versions don't show them, and everything that was in them is in the list. Somebody with an older version still sees them.

## Channels

A channel is for announcements. Only the owner and admins post there, and everybody can react and vote in polls. The posts stand below each other without bubbles, and one's own look like all others.

Up to version 0.4.1, admins could let members comment on posts. Newer versions show and count these comments nowhere, but they stay stored until their post, their room or their writer's posts are removed. The community rules still accept them, so that nobody had to update: somebody with an older version can comment in a channel that was made with one, and only others with such a version see it. The first change to the channel's name, description, section or settings with a newer version ends that for everybody.

## Mentions

Typing **@** in a room, a channel or a caption offers the members to choose from. The name then links to that person's card, and they hear of it:

- **A notification**, unless the room or the community is muted.
- **A line in "Waiting for you" on Home**, also from muted places, with a button that leads to the message.
- **An @ beside the name of the room**, and one in the conversation. A click on either leads to the oldest mention.

All of that goes away once the message has been on screen, on all their devices, or after 30 days. Reading further down in the room is not enough, because the mention can be above that. A member can't tag everybody at once, and there are no tags in polls and private messages.

**Names.** The message says who is meant, so a tag shows the name that the person has now, and it works if two people have the same one. The text has the name as well. Versions before 0.4.1 show that, and tell nobody.

**Blocking.** Two people of whom one blocked the other are not in each other's list after **@**. On their screens, the name of the other one in somebody else's message is only text. Where blocking hides nothing, tags work too, see [Blocking somebody](#blocking-somebody). Who takes private messages makes no difference to tags.

`lib/mentions.js` finds the tags in a text. They are sealed with it, so the community's rules know nothing about them. Each device looks for mentions in the newest 2,000 messages of a room when it starts, and after that in what is new.

## Pictures, files and links of a room

The **i** button above a room or channel shows its name and what it is for, which admins can change right there, and everything that was shared in it: pictures, files and links, newest first. Clicking a picture or a video opens it over the whole window, with a button that leads to its message. Clicking a sound plays it. Other files can be saved from the list, and links open in the browser.

Opening the list downloads nothing. A picture that is not on this computer yet shows as its name. Files in polls are not listed, because one of them can give away the answer to a quiz. Private messages have no such list yet.

## Forwarding messages

The **Forward** arrow beside a message, next to **Reply**, passes it on to another room or channel of the same community where the person can post, or to somebody they have a private conversation with. That place opens with the message above the box to write in, like for a reply, and something can be added. Its pictures and files go along. Polls can't be forwarded.

- **What was added is the sender's own.** It can be edited, and it stays when the original is deleted, with "Deleted Message" above it. Removing it takes the forward along. Forwarding such a message passes on only the message that was forwarded, not what was added.
- **It always shows who wrote the original.** A forward of a forward names the same writer. Nobody can change the words of a forward. If the writer edits the original, its forwards follow.
- **Never to another community, and nothing out of a private conversation**, not even what was forwarded into it.
- **"Forwarded from" leads to the original**, for people who are in that community. Others see only the name of the writer.
- **A forward goes with its original:** when the writer or a mod removes it, when its channel post is removed, when its room or channel is deleted, and when everything by the writer is erased, because they left or were banned.
- **A time limit is different.** A forward has the limit of the room or channel that it was sent to, and stays when the original is past its own, also if that room is deleted later. The writer can still remove it.
- **Removing a forward** leaves the original alone. Whoever may remove the original too finds a checkbox for that, off by default, which also removes all its other forwards.
- Who blocked the writer, or reported the original, sees no forwards of it.

**In a community**, `forward` in `lib/rules.js` names only the message. Every member's app copies it from the history as it is, still sealed. So a modified app can't put words in somebody's mouth, and the files are not stored a second time. They are erased with the last message that has them. What somebody adds is an ordinary message of theirs that answers their forward and is dated a millisecond later. The app shows such a pair as one message, and version 0.4.1 shows a forward and a reply to it. This works once the owner's app has version 0.4.1 or newer.

**In a private message** it is a copy, with its files, because the other person may not be in the community. The app of whoever forwarded it has to remove it again, when it hears that the original is gone (`_pullForwards` in `lib/client.js`). So:

- The copy goes once that person's app runs, and then reaches the other person's devices like any deletion.
- When the person who forwarded it leaves the community or is banned, or the community is deleted, their app could no longer find out, so it removes their forwards from there at once.
- The other person gets the writer's name, and a sealed reference that only members of the community can open. Nothing says which community it is.
- The name comes from the app of whoever forwarded it. A modified app could make one up.
- A version before 0.4.1 doesn't show a private forward until it is updated, because it would look like the sender's own words.

## Previews of links

A message with a web link shows a small card under it: the website, the title of the page, a few words and a picture. The link itself stays in the text. This works in rooms, channels and private messages, for the first link in a message.

- **The writer's app makes the preview** and sends it with the message, encrypted like the text. The apps of readers never contact the website, unless somebody clicks the link.
- **The website sees the writer's internet address**, as if they had visited it, already while they write. The request does not say that it comes from this app. The **x** beside a preview takes it away, but by then the website was asked.
- **Only the website's address can be trusted.** It comes from the link. A modified app can send any title and picture with it.
- A link that is added to a message by editing gets no preview. Taking the link out hides its preview.
- In private messages, previews start once the other person has accepted the request.
- A link has to start with `http://` or `https://`. Pages are only read over HTTPS, and pages that need a sign-in, or that build themselves with scripts, may have no preview.

`lib/preview.js` reads at most the first 1 MB of a page and 5 MB of its picture, follows up to five redirects, and gives up after 8 seconds for each. It refuses every address that is not on the public internet, also after a redirect, and connects to the address that it checked, so a link can't reach into the writer's own network. The window then draws the picture again as a JPEG of at most 32 KB. In a community it is stored like one more file of the message, so it is erased and passed on with it, and a message that already has ten files has no room for it. In private messages it travels in an event of its own.

## Captions

Choosing, dropping or pasting files opens a window that shows them, with a field for a caption. This works in rooms, channels and private messages.

- **One caption, or one each.** One caption covers all files, in one message. With **Caption each**, every file goes in a message of its own, so each can be answered, edited or removed by itself. If one of them can't be sent, it stays in the window with its caption.
- **What was already written** in the message box becomes the caption, and comes back if nothing is sent.
- A caption can be added or changed later with the menu of the message. It can also be removed, except in private messages, because other versions refuse an edit without text.
- An open picture or video shows its caption. A link in a caption gets no preview.

A caption is the text of the message, so nothing is stored differently. Version 0.3.1 and earlier show it above the files instead of under them.

## Photos

The sender's app prepares photos before they are sent, in rooms, channels, polls and private messages. The window for sending shows the result and its size.

- **Large photos get smaller.** A JPEG or WebP over 1 MB, or a PNG over 3 MB, becomes a JPEG with at most 2560 pixels on its longer side. What is much longer than wide, such as a panorama, keeps 1440 pixels on its shorter side. If that saves less than a fifth, the original is sent.
- **Photos of iPhones** (HEIC) become a JPEG, so every member sees them on every computer, also with an older version. They also work as an icon or profile picture. HEIC photos that were sent before stay files to save.
- **The place is left out.** Drawing a photo again drops its hidden details. A small photo that says where it was taken is drawn again for that reason alone.
- GIFs, other animations and transparent pictures stay as they are. A photo that can't be read is sent as a file.
- The original can't be sent as a photo. In a ZIP file it stays untouched.

HEIC is read by [libheif](https://github.com/strukturag/libheif), in the WebAssembly build of [libheif-js](https://github.com/catdad-experiments/libheif-js), which works the same on every system. It runs in a worker in the window, and only on photos that the person chose, never on what others send. It has the LGPL license and stays a file of its own in the app, so it can be replaced. It has had security fixes often, so keep it up to date.

## Pictures

- **Community icon.** Admins and the owner upload, change or remove it under **Community settings**. Every member sees it in their list of communities.
- **Community banner.** Admins and the owner upload, change or remove it in the same place. Every member sees it above the list of rooms, unless their window is very low. The app cuts out the middle and makes it at most 960 by 456 pixels.
- **Your picture.** Click your name, then the camera on your picture. You set it once, and it shows beside your name in all your communities and on all your devices. Only you can set it.
- **Removing somebody's picture.** Mods, admins and the owner can do that from the member list, without banning the person. It covers only that community, and does not work on someone with a higher role. The person can choose another picture. It also removes what they wrote about themselves, see below.
- For icons and pictures of people, the app cuts out the middle square and makes it at most 256 pixels wide. Cutting also drops hidden details of a photo, such as where it was taken.
- Every member's app fetches the pictures as soon as it can, so they reach people while whoever set them is offline. Without a picture, the initials show.
- A picture that was changed or removed disappears at once, and is erased from members' devices about a minute later, or when they are next online. The same goes for the picture of someone who leaves or is banned.

## Profile cards

Clicking a name or picture opens a card about the person: a larger picture, their role in this community, a few words about themselves, and buttons to message or block them. It also lists the communities that both people are in. It never names others. In a community, the card also has the pictures, files and links that the person shared there, listed like those of a room.

- Everybody can write up to 300 characters about themselves, in the panel that opens from their name. Like the name and picture, the text is the same in all their communities and on all their devices.
- Mods, admins and the owner can remove the text of somebody whose role is not above theirs, in their community only. This and the picture go together: whoever has both loses both, and can set them again.

## Color themes

The owner and admins choose one of nine color themes under **Community settings**, and everybody in the community sees it. Dawley is the default. Every theme has a light and a dark form. The bar on the left, Home and private messages always look the same. This works once the owner's app has version 0.4.3 or newer.

## Light and dark mode

Dawley follows the computer until you click the moon or sun at the bottom of the bar on the left. That switches between light and dark, on this computer only, and stays after a restart. **Appearance > Automatic**, in the panel that opens from your name, undoes it.

## Moderating posts and people

- **Removing a message** (**Remove This Post** in its menu), your own or somebody else's, erases it for everyone, with its files. It cannot be restored. Replies to it show "Deleted Message".
- **Your own message** disappears without a trace in the app, for you and for everyone else. The community's records still hold that there was a message by you, but not what it said.
- **Somebody else's message** leaves a marker that only admins and the owner see: "REMOVED BY" with the name and role of whoever removed it.
- **Removing a person** also bans them from this community. They cannot rejoin with any invite code until an admin or the owner chooses **Unban** in their menu in the ban list, below the members. After that they need an invite and come back as an ordinary member.
- **Removing a person** can also delete everything they posted, in every room and channel. Their reactions and votes stay, and so do options that they added to other people's polls.
- **Removing everything by someone who is gone** is also possible later, whether they were banned or left by themselves. Admins and the owner find **Remove All (name)'s Posts** in the menu of that person in the ban list. Mods, admins and the owner also find it in the menu of any message by that person.
- **Leaving a community** can erase everything you put into it: messages, files, polls, votes and reactions, and options you added to other people's polls with the votes for them. Polls by others that have ended keep their results: your votes still count, without your name, and options you added stay. As with messages that you remove yourself, nobody sees a marker. Your name stays in the community's records.
- A ban recognises a person by their identity, the one behind their recovery phrase. Erasing the community from a device does not change that. There is no central server or sign-up, so **someone who starts over with a new identity and gets a new invite is a new person to the app.** Removing someone does not affect the invite codes of others. The ban list is hidden from mods and members by the app only: someone with a modified app could read it.
- A time limit also deletes the markers, on the day that the message would have expired.

To erase your content when you leave, somebody else has to be online. The app waits until another device has received the request before it wipes yours, and tells you if that is still to come. Members who are offline erase their copies when they are next connected.

## Blocking somebody

**Block** is on the card about a person and in the menu of a private conversation. It works both ways: the two people are gone for each other, on all their devices.

- **Everything by the other one disappears** in all communities: messages, files, reactions, their picture and their place in the member list. For everyone else, nothing changes.
- **The private conversation is deleted for both**, with its files. This can't be undone. Neither can write to the other.
- **Their files are erased from your devices**, and are not downloaded again, also not as copies for others.
- **It isn't offered between two people who share a community where one of them is a mod, an admin or the owner**, private messages included. Those have to see what goes on, and be reached. It works again once they no longer share such a community, or neither has a role there any more. Private messages can still be turned off for everybody.
- **If somebody gets such a role later, a block from before stays** until it is lifted. But the two then see each other's posts in that community, for as long as the role lasts.
- **The other person gets no notification, but they can notice.** Their app has to know, to do its part. Mods and admins are not told.
- The text of posts is hidden, not erased. The history of a community has to be complete on every device, and it is encrypted there. Someone with a modified app could still read it, or keep the private conversation.
- Votes in polls still count, but without a name. An option that the other one added loses its text.
- Whoever you blocked is listed under **Blocked people**, in the panel that opens from your name. Nothing else shows them. After you unblock them, the posts come back for both, and either one can send a new request.

The other person's part works once their app has version 0.4.1 or newer and has been online. **Get outside help** in the dialog leads to the [CyberTipline](https://report.cybertip.org) of the National Center for Missing & Exploited Children, for sexual images or abuse of a child. The app itself sends nothing there.

## Deleting a community

Only the owner can do this, with **Leave or delete community** in the community's menu. It works with any number of members, also with none, and with nobody else online. It cannot be undone.

- Every member's app erases the community from that computer and says that its owner deleted it. Invite codes stop working. Private messages between members stay.
- **Members who are offline** lose it later. Every device that knows keeps a small signed note that the community was deleted, and passes it on whenever the app runs, also after the community itself is erased. So does an always-on peer: leave it running for a while. The note is also on the public network that Hyperswarm uses, for up to two days after the last of those devices was online. If a member finds neither, they keep their copy, which nobody else adds to, and can erase it by leaving.
- A member's app only believes a note by the person who is the owner according to its own copy. Somebody who missed that the community was handed over, and finds nobody who can tell, therefore keeps their copy as well.
- Somebody who was still waiting to join is not told, and can cancel.
- If your recovery phrase leads to the deleted community, you now also need an invite code from another of your communities to use it. The app says so.
- Versions before 0.4.1 don't know such notes. They keep the community until they are updated.

The note is in `lib/ended.js`. It is sealed, so that only people who were in the community can read it.

## Reporting posts

Anyone can choose **Report** in the menu of a message that somebody else wrote and that they cannot remove themselves.

- **It alerts the people who can remove the message:** mods, admins and the owner, with a notification and a notice above their own name that opens the list of reports. Mods don't get reports about admins or the owner. Nobody sees reports about their own messages. If nobody else can remove the message, the app says so before the person reports it.
- **It hides the message from the person who reported it**, on all their devices, and erases its files there. They cannot bring it back.
- **Reviewers see who reported it.** The list shows the text, but no pictures until they choose **Show**. They remove the message, which also clears its reports, or dismiss the report. A dismissed report disappears for all reviewers, and the message stays hidden from whoever reported it. Others can still report it.
- A report stays when the person who made it leaves or is banned.
- It goes only to people in the community, not to any authority or to the makers of the app.

The app shows reports only to those people, but **someone with a modified app could read them**, also the author of the message. Reporting works once the owner's app has a version that knows it, see the last point under [Known limits](#known-limits).

## Polls

Anyone who can post somewhere can make a poll there, with the chart button beside the message box. Polls follow Telegram's:

- Up to 12 options, a description, and a picture or file for the question and a picture for each option.
- Everyone can see who voted for what, in rooms and in channels, as soon as they can see the results.
- One answer or several, votes that can be changed or are final, and a different order of options for each person.
- Options added by others, if the creator allows it. People can take back their own option until somebody else votes for it.
- Quizzes with one or more correct answers and an explanation.
- A time limit of up to 31 days, and results that stay hidden until the end. The creator always sees them, and can end the poll early.
- A notification to the creator for each vote.

A person has one vote, however many devices they use. Polls cannot be edited after posting. Telegram's anonymous polls, locations, limits by country and statistics graphs are not included, and an option added later cannot have a picture.

The app hides unfinished results and quiz answers, but there is no server to keep them secret. **Someone with a modified app can see both.** They could also backdate a vote to get past a time limit. Ending a poll by hand stops votes from everyone.

## Deleting old content automatically

Each room and channel can have its own time limit, in days, weeks or months of 30 days. Any admin can set, change or remove it under **Auto-delete** in the panel behind the **i** button, and everyone sees it at the top.

- It covers everything: messages, files, polls with their votes, and pinned messages.
- Unlike in Telegram, it also covers what was posted before the limit was set. The app says how many messages that deletes and asks first.
- The time counts from posting. Editing a message or reacting to it does not extend it.
- Making the limit longer or removing it does not bring anything back.

Every app hides expired messages on time by its own clock, and erases their files from its own storage within about an hour, or when it next starts. The always-on peer does the same. An admin's app then deletes the messages from the community's current data. Until one has been online, they are hidden, not deleted. The same goes for the last messages in a room that has gone quiet, until somebody posts again: the time counts only up to the newest message, so that an admin's computer with a wrong clock cannot empty a room for everyone.

The limits of deleting by hand apply here too, see below.

## What Dawley can't do

- **It resists censorship, but it isn't immune to it.** No single company can switch a community off, but a network or a government could still try to block the connections. Members' computers find each other through a shared public network that this project doesn't run.
- **It doesn't make you anonymous.** Computers that connect directly can see each other's internet address. If being identified would put you in danger, don't rely on Dawley.
- **Link previews contact the website**, which sees the internet address of whoever writes the link. See [Previews of links](#previews-of-links).
- **Somebody has to be online.** Messages arrive when a member who has them is connected. An [always-on peer](#keep-an-always-on-peer-running) helps, and it can read everything in the community.
- **Files in private messages need both people online** at the same time at some point. If their networks never allow a direct connection, the text arrives but the files don't.
- **Private messages leave traces, and nobody can moderate them.** The computers that hold one for you can't read it, but can see who it is for, when it was sent, and internet addresses. See [Private messages](#private-messages).
- **Deleting has limits.** Nobody can take back a copy that someone saved, and the encrypted original stays in the stored history, where a member with a modified app could still read it.
- **Someone who starts over is a new person.** Somebody who was banned could come back with a new identity, if they get an invite code.
- **Your keys are on your computer without extra encryption.** Whoever gets into it could read your communities and act as you.
- **It's an early version.** No real community has relied on it yet, and nobody outside the project has reviewed its security. Neither Apple nor Microsoft has checked it.
- **Downloads and updates come from GitHub.** If GitHub removed them, installed copies would keep working, but new versions would have to reach people another way.
- **It will change.** A new version may not open communities made with an older one.
- **The law still applies** to you and your members. Reports go to your own team, not to the makers of Dawley or to any authority.

## What privacy means here

- Messages, names and files are encrypted. Only members hold the keys.
- Removing someone or signing out a device replaces the community key. The new key is made by the first mod, admin or owner online. Those devices cannot read anything sent afterwards. They can still see that activity happens, and keep what they already received.
- Deleting a message, or a whole room or channel, removes it from the app, and its files from every member's storage, but nobody can erase a copy that someone saved. The encrypted original of the text also stays in the history that members and the always-on peer store, and someone with a modified app could read it there. This is the same when a time limit deletes a message.
- New members can read past messages.
- Keys are stored unencrypted in the app's data folder, so protect the device itself.

## Known limits

- Link a second device instead of copying the data folder to it. A copied folder corrupts that member's log.
- A device belongs to one person. To use a device that already has communities as somebody else, sign it out or leave those communities first.
- To sign out a device, another of your devices has to be in all the same communities.
- Whoever has one of your devices can join new communities as you, even after you sign it out, until you block it with your recovery phrase. They cannot get back into yours.
- Blocking can't keep somebody with a stolen device from starting a community of their own and appearing there as you. If they linked another device to it before, people in that community who write to you for the first time also reach that device.
- A blocked device is let in if the network does not answer, or if whoever lets it in has version 0.1.3 or older. Those versions also can't use a phrase that has blocked a device, so recover with the newest one.
- Each community has its own connections, so being in very many of them takes more memory and network traffic. This has been tested with a handful.
- One of the owner's devices puts the shared history in its final order. If it is lost for good, everything keeps working, but joining a community with a long history takes longer.
- The name, icon, banner and the order of the list are saved separately, so admins who change different ones at the same time don't undo each other. If two change the same one, the change that is ordered last stays, and nobody is told.
- Files can be up to 20 MB each, ten to a message. A photo can be up to 100 MB if it is under 20 MB once it is smaller.
- MP4, MOV, M4V and WebM videos play in the app. Which formats inside them work depends on the computer: HEVC, which many iPhones record in, plays on a Mac but not in the Linux build. What does not play can still be saved.
- A video in a community shows its opening picture before anybody downloads the video. The sender's app makes it, at most 64 KB large, and stores it as one more chunk right after those of the file, so it is erased and passed on with the file. In private messages, each app makes it from the video once that has arrived. Videos sent with version 0.2.1 or earlier show it once they are played.
- MP3, M4A, AAC, WAV, FLAC, Ogg, Opus and WebM sounds play in the chat, one at a time, and go on while another room or conversation is open. A sound is downloaded only once somebody plays it. In a community, the sender's app reads the title, artist and length and sends them with the message, sealed like the text, and stores the cover like the opening picture of a video. In private messages, each app reads them from the file once that has arrived. Ogg, Opus, WebM, WAV and AAC files show no cover, and the last three no title but the name of the file. Version 0.2.1 and earlier show sounds as files to save.
- Version 0.2.1 and earlier show links without their previews.
- Version 0.4.1 and earlier have sections instead of one list. They ignore the order that rooms and channels were dragged into. If an admin moves a section with such a version, that order is lost.
- The Mac and Windows have installers. Neither is verified by Apple or Microsoft, see [Mac installer](mac-installer.md) and [Windows installer](windows-installer.md). Installed copies update themselves, see [Updates](updates.md). On Linux the app runs from source.
- Communities made with an earlier version do not open in this version. The app offers to erase them so you can start again.
- Version 0.1.1 and earlier do not show pictures, and an always-on peer with such a version does not pass them on. Renaming a community with such a version drops its icon. After a mod, an admin or the owner removes somebody's picture, devices with such a version keep working, but their stored history stays out of step with the others for good. So everyone should update before that is used.
- Once the owner's app has 0.4.3, everybody in the community needs it, see the point about `lib/rules.js` below.
- The same goes for 0.4.1, 0.4.0 and 0.2.1. Until 0.2.1: version 0.2.0 and earlier do not show banners, sections, lists of files or profile cards. Changing the name or picture with such a version drops the text about the person. If an admin renames a community or changes its icon with such a version, its banner and sections are gone, and editing a room takes it out of its section. An always-on peer with such a version does not pass banners on.
- Every member needs a version that knows the community's rules. A change to `lib/rules.js` raises `LEVEL` there and has no effect until the owner's app has the new version. From then on, older versions stop and show that they need an update, and go on where they stopped once they have it. Versions up to 0.1.2 don't stop, and their stored history can get out of step for good.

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
npm run test:stress  # many members with bad connections, at random; see test/stress.js for more and longer rounds
npm run test:ui   # drives real app windows; on Linux without a screen, prefix with xvfb-run -a
npm run test:ui:communities
npm run test:ui:ended
npm run test:ui:polls
npm run test:ui:expiry
npm run test:ui:moderation
npm run test:ui:reports
npm run test:ui:invites
npm run test:ui:pictures
npm run test:ui:sound
npm run test:ui:photos
npm run test:ui:previews
npm run test:ui:available
npm run test:ui:home
npm run test:ui:mute
npm run test:ui:mentions
npm run test:ui:private
npm run test:ui:rooms
npm run test:ui:arrange
npm run test:ui:lost
```
