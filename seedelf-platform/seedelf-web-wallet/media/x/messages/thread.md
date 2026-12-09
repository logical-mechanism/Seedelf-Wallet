# Messages, privately

A thread on X: how Seedelf Messaging carries a message to a Seedelf by its name, end to end encrypted, with nothing on the server saying who it's for; and where the Seedelf comes in, from the switch that lists it to showing it to the other side. Seven posts, the first six with an image each. Each post fits X's 280 characters (a link counts as 23).

It's written to sell, for someone who wants privacy rather than the maths; the docs keep the limits. Every claim in it is still checked against [flows.md](../../../docs/flows.md#messages-seedelf-messaging) and [privacy.md](../../../docs/privacy.md#seedelf-messaging).

The Seedelfs in the images (pixel, orchid, nova, tidepool, sable) are made up: their names are random beyond the tag, and their pictures are drawn from those names as the wallet draws them ([seedelf-mark.js](../../seedelf-mark.js)).

## 1 · [01-the-loop.png](01-the-loop.png)

> Your Seedelf is a name people can pay privately. Now it's a name people can message privately too. Let's look inside Seedelf Messaging: end-to-end encrypted chat in your #Cardano wallet, where nothing on the server says who a message is for. 🧵👇

**Alt text:** A diagram titled "Messages, privately": how a message reaches your Seedelf, in four steps. Step 1, Turn on: your Seedelf goes on the list, a public list of the Seedelfs taking messages. Step 2, Look up: their wallet, which writes to your Seedelf by its name, finds it on the list. Step 3, Seal: their wallet seals the message and posts it to the relay, which holds everyone's messages, sealed and alike. Step 4, Find: your wallet finds and opens yours. Ticks: end-to-end encrypted; nothing on the server says who a message is for; a key of its own, never the key to your funds; no phone number, no email, just your Seedelf.

## 2 · [02-your-seedelf.png](02-your-seedelf.png)

> It starts with your Seedelf. Turn one on and it goes on a public list of Seedelfs taking messages, so anyone can write to it by its name. No phone number, no email. Nothing is listed until you turn it on, and turning it off takes it down.

**Alt text:** Titled "Your Seedelf takes messages", step 1: turn one on, and anyone can write to it by its name. On the left, Your Seedelfs: pixel with its switch on, orchid with its switch off. An arrow, listed publicly, goes to the list of Seedelfs taking messages, read by anyone: tidepool, nova, pixel (outlined as yours) and sable, each with its round picture and its short name. Below: off until you turn it on, since nothing is listed by itself and turning it off takes it off the list; and a key of its own, since Messages read and write with their own key, never the one that holds your funds.

## 3 · [03-sealed.png](03-sealed.png)

> Someone writing to your Seedelf looks it up on the list, and their wallet seals the message to your key, right on their device. Every message wears a fresh disguise and is padded to 2, 8 or 32 KiB, so even its length says little.

**Alt text:** Titled "Sealed before it leaves", steps 2 and 3: their wallet seals the message to your key, on their device. On the left, their message, to pixel, found on the list: "gm! Is your pixel art still for sale?", sending. An arrow with a lock, sealed to your key, goes to what leaves their device: lines of random-looking hex, 2 KiB. Below: only your key opens it, sealed end to end before it leaves their device; a fresh disguise, so no two messages look alike, even to the same Seedelf; and its size says little, since every message is padded to 2, 8 or 32 KiB.

## 4 · [04-one-pile.png](04-one-pile.png)

> Then it lands on the relay: one pile of everyone's sealed messages, all alike. Every wallet taking messages downloads them all and checks each with its own key, and only yours open for you. The server carries what it can't read, and nothing on it says who a message is for.

**Alt text:** Titled "One pile for everyone", step 4: every wallet taking messages downloads them all; only yours open for you. The relay, everyone's messages sealed and alike, holds twelve locked tiles of hex that look the same. Three are outlined as yours, and only your key can tell which. An arrow, only yours open, goes to your Seedelf: your wallet opens what's yours. Below: everyone downloads everything, so nothing on the server says who a message is for; and it carries what it can't read, sealed end to end and dropped from the server after 36 hours.

## 5 · [05-requests.png](05-requests.png)

> A stranger's first message lands as a request from an unknown sender, and it costs their device seconds of work, so spam isn't free. Until you reply, nothing tells them you've read it. Reply, and every message gets fresh keys: the Double Ratchet, the algorithm Signal uses.

**Alt text:** Titled "Strangers knock first": a first message waits as a request, until you answer it. On the left, a request from an unknown sender, who wrote to your pixel: "gm! Is your pixel art still for sale?", with an Accept button and the line "Until you reply, nothing tells them you've read it." An arrow, you reply, goes to a conversation: their message, your reply "It is! 120 ₳" and theirs "Deal. Sending now", each reply marked with a new key. Below: spam isn't free, since a stranger's first message costs their device seconds of work; text, never a trap, since links in a message aren't links and none starts a payment; and fresh keys every message, with the Double Ratchet, the same algorithm Signal uses.

## 6 · [06-show-my-seedelf.png](06-show-my-seedelf.png)

> Who wrote? You decide. A first message names no Seedelf of yours. Once they've replied, you can show them which Seedelf is yours, with a proof only they can check. Their wallet checks it on the chain before it names you.

**Alt text:** Titled "Show your Seedelf, if you want": you write first as an unknown sender, and choose when to say who you are. On the left, what they see first: Unknown sender, who wrote to your nova; it names no Seedelf of yours. A Show my Seedelf button, pressed after they reply, leads to what they see after: pixel, with its picture and short name, verified on the chain. Below: your choice, only after they reply and only if you want to; for their eyes only, since only they can check the proof and it proves nothing to anyone else; and checked on the chain, since their wallet checks it before naming you, and one that fails names no one.

## 7 · no image

> Messages are live on mainnet: turn on a Seedelf and say gm. It's free, open source, and a real privacy wallet for #Cardano.
>
> Wallet: https://chromewebstore.google.com/detail/seedelf-wallet/dkefopeefhophfkjkkdebhoklagjdmcp
> Issues: https://github.com/logical-mechanism/Seedelf-Wallet/issues
> Discord: discord.gg/r8VwV2jGBy
