# Installing Porta as a PWA

Porta is a [Progressive Web App (PWA)](https://developer.mozilla.org/en-US/docs/Web/Progressive_web_apps):
a website that can be installed on your device and used like a native app.
Once installed, it launches from your home screen or app launcher with
its own window and receives updates automatically.

## How to install

| Platform             | Steps                                                                                                                                                                                                    |
| -------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Android (Chrome)** | Tap the browser menu (⋮) → **Install app** or **Add to Home screen**. See [Chrome: Install PWAs](https://support.google.com/chrome/answer/9658361).                                                      |
| **iOS (Safari)**     | Tap the Share button (↑) → **Add to Home Screen**. See [Apple: Add to Home Screen](https://support.apple.com/en-us/108379).                                                                              |
| **Desktop (Chrome)** | Click the install icon (⊕) in the address bar, or go to the browser menu (⋮) → **Install Porta**. See [Chrome: Install PWAs](https://support.google.com/chrome/answer/9658361).                          |
| **Desktop (Edge)**   | Click the install icon (⊕) in the address bar, or go to Settings (···) → **Apps** → **Install Porta**. See [Edge: Install PWAs](https://learn.microsoft.com/en-us/microsoft-edge/progressive-web-apps/). |

> **iOS 26 and later:** If the top of the app is dark and blurred, you added it with
> Porta 0.16 or earlier. Remove it from the home screen and add it again. You may
> have to sign in and choose your settings again after that.

> **Note:** PWA installation requires HTTPS or `localhost`. If you access
> Porta over LAN by IP address, the install prompt will not appear.
> Use [Cloudflare remote access](../README.md#remote-access-with-cloudflare) for a
> full PWA experience on mobile.

## Notifications

Porta can tell you when an agent asks something or has finished. Switch this on in the
settings of Porta, on each device that should tell you. The device has to open Porta
through `https://`. Only on the machine that runs Porta, `localhost` works as well.

- On a **computer**, the page of a chat shows them while you look at something else.
  They are about that chat only, and the page has to stay open.
- On a **phone or tablet**, the machine that runs Porta sends them for all chats, also
  while Porta is closed or the screen is locked.

### On a phone or tablet

- An **iPhone or iPad** needs iOS 16.4 or later. Add Porta to the home screen, open it
  from there, and switch notifications on. A tab in Safari cannot show any.
- The **machine that runs Porta** needs access to the internet, even if you use Porta
  only at home.
- **Two browsers or two addresses** on one device count as two devices. Switch
  notifications on in one of them only, or each one comes twice.

You get no notification while you have that chat in front of you. If one cannot be sent
because a connection is down, Porta tries again for about 20 minutes.

In a chat with **Antigravity alone**, Porta tells you what becomes of the messages and
answers that you send through Porta, and of everything that is at work when Porta
starts. It does not notice what you begin in the window of Antigravity itself.

A notification reaches a device through the push service of its browser, which belongs
to Apple, Google, Mozilla or Microsoft. Porta encrypts it for the device. The push
service sees when your server sends something, but not what it says or which chat it is
about.

**If you lose a device**, it goes on showing the beginning of every answer. Take away
its access to Porta first: set a new [access token](../README.md#lan-access), or end
its session in [Cloudflare Access](../README.md#remote-access-with-cloudflare). Then
delete the file `push.json` in Porta's data folder, which is `~/.porta` unless you have
set `PORTA_DATA_DIR`. Your other devices get notifications again as soon as you close
Porta there and open it again.
