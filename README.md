# Phone Pickleball

The monitor runs the court. Your phone is the paddle.

## Run it

```powershell
npm install
npm start
```

1. Open **http://localhost:3000** on the computer connected to the monitor.
2. Put your phone on the **same Wi-Fi** and scan the QR code.
3. The phone page uses this computer's own self-signed certificate. Tap **Advanced → Proceed** once.
4. Calibrate on the phone: height and hand, then **Center**, then the **360° sweep**.
5. Tap **Play**.

While you play, the phone shows only the court: swipe up to move up, swipe down to move back, and the Net / Mid / Baseline ladder shows where you are. Everything else is behind the small **⚙** at the top right: Recenter, the score, step tracking, hit zone, hit guide, New match and Recalibrate.

No phone? Press **M** on the monitor to play with the mouse.

## Play online (two desktops)

Two people, each at their own computer with their own phone (or the mouse), play each other.

1. Both open the game from the same server. This computer uses http://localhost:3000. The other desktop opens the address shown at the bottom of the **Play online** panel, for example http://192.168.x.x:3000.
2. One player types a name and clicks **Host a match**. The other clicks **Join** next to that name under **Open matches**, or types the 5-character match code.
3. Each player connects a paddle as usual: scan the QR code on **your own** screen, calibrate, tap **Play**. Or press **M** for the mouse. The match starts once both are ready, and the host serves first.
4. **R**, or **New match** in the phone's **⚙** Settings, starts a rematch. **Leave match** ends it and you're back to playing the CPU.

During a match, **O** shows or hides the online panel. The score shows your opponent's name, and the status panel shows the delay to them.

Each desktop runs the rally itself. Whoever hits the ball sends where it's going, and the player it's heading to makes the call (in, out, net, missed). On the same network the delay is a few milliseconds.

**Over the internet:** a desktop outside your network can't reach this computer by default. Give the server a public https address, for example with a Cloudflare tunnel (`cloudflared tunnel --url http://localhost:3000`), and have everyone open that address, including this computer. The game then hands out phone and share links on that address too, so phones work from any network, without the certificate warning.

## Controls

| Action | How |
|---|---|
| Move | Side to side and back: automatic, your player runs to the ball. Up the court: you choose, see the next row |
| Court position | Every point starts at the baseline. Once the ball is in play, **swipe your thumb up the phone screen** (toward the monitor) to move up: once to mid-court, twice to the net (just behind the kitchen line). Swipe down to move back. Anywhere on the play screen works, so you don't have to look, and a swipe in the middle of a swing doesn't count. The ▲ or ▼ lights up when you move. You can also tap **Net / Mid / Baseline** on the phone, take a real step toward the screen (see **Steps** below), press **W / S** (or **↑ / ↓**) on the monitor, or scroll the mouse wheel when playing with the mouse. The bar at the bottom of the monitor shows where you are |
| Volley | Up the court your player takes the ball in the air, before it bounces. Not the serve or the return of serve: those two must bounce first (the two-bounce rule) |
| Smash | A high ball hit hard with the paddle up: tip the paddle back past straight up, then swing it down hard. It counts above about 1.6 m (1.4 m near the net, scaled to your height); the ball goes off at around 80–95 km/h, the screen shakes and the phone gives a big double buzz. Smash from mid-court or the net. At the baseline the hit guide tells you to step in. The guide says **Paddle up** while a smash ball comes, then **SMASH!** |
| Paddle in front of you | Tilt the paddle up, as far as straight up (ready position, phone in front of your stomach). The elbow bends and the paddle comes in close |
| Reach overhead | Tip the paddle back past straight up, top leaning toward you, as if cocking it behind your head. The arm rises above your head and the first-person camera looks up at it. With the mouse: the top of the screen |
| Reach | Point the paddle out to the side or down. The arm straightens |
| Low balls | Point the paddle further down, past about 30°. Your knees bend, lowering the whole body (and the first-person camera), so the paddle gets down to a ball near the ground: about 0.4 m high pointing 55° down, about 0.1 m pointing straight down. With the mouse: the bottom of the screen |
| Hit | Swing the phone through the ball (fast swings also straighten the arm). You have to swing: a paddle held still lets the ball through |
| Hit zone | Pick **Large / Normal / Small / Tiny** in the phone's **⚙** Settings, or press **H** (or **−** / **+**) on the monitor. It's remembered. See the table below |
| Hit guide | **G** on the monitor or **Hit guide** in the phone's **⚙** Settings turns it on or off. A ring marks where your paddle should meet the ball (green when your paddle is there), an outer ring closes in with a countdown in seconds until **SWING!**, the ball glows once it's in reach, and shots going out say "let it go" |
| Power | Swing speed (phone gyroscope) |
| Feel | The phone buzzes every time you hit the ball, longer for harder hits, a big double buzz for a smash, and a short tick when a swipe or a step moves you. iPhones don't let web pages vibrate; on iOS 17.4 to 26.4 you get a light tap instead, later versions give nothing |
| Direction | Timing: meet it early = cross-court, late = down the line |
| Lob | Turn the screen toward the sky at contact |
| Recenter | Tap **⚙** on the phone, point it at the screen, tap **Recenter** (fixes drift). You're straight back on the court |
| Camera | **V** on the monitor: first person (default) or chase view |
| CPU level | Keys 1, 2, 3 on the monitor (easy / normal / pro): how fast and accurate the opponent is. The CPU also pops some balls up (your smash chances; most on easy), lobs you when you come to the net (most on pro), hits at your feet when you're up close, and now and then gets its paddle on a smash and pops it back up (more often on pro) |
| New match | **R** on the monitor or **New match** in the phone's **⚙** Settings |
| Online | **O** on the monitor: host, join or leave a match against another desktop (see above) |

### Hit zone sizes

How close your swing has to pass the ball. Every size needs a swing: a paddle held still never hits.

| Size | Swing within | Notes |
|---|---|---|
| Large | 65 cm | Swinging as the ball reaches the space in front of your chest also hits it |
| Normal (default) | 42 cm | The game's original size |
| Small | 30 cm | |
| Tiny | 20 cm | |

A swing that ends just before the ball arrives (up to 0.15 s) still counts.

## How the tracking works

A phone only reports its rotation accurately, not its position. The game turns rotation into an arm (shoulder, elbow, hand, paddle) with an arm model:

- **Arm length:** measured during the 360° sweep. When you swing in circles, the phone is pushed outward along its long axis by (arm length × spin²), so dividing that acceleration by the spin rate squared gives the distance from your shoulder. If the phone doesn't report that acceleration, or the swing was too slow, the game estimates it from your height (about 44% of height, shoulder to grip).
- **Elbow:** the phone's top edge is the paddle direction. Where your hand is gets inferred from it: paddle tilted up (even straight up) means the hand is tucked in front of your chest, tipped back past vertical means the arm is raised overhead, pointing out or down means a straight arm, across your body means a bent backhand. Swinging hard straightens the arm. The elbow is then solved with two-bone IK. A paddle held straight up at your stomach and one held straight up above your head point the same way, so the phone can't tell them apart; that's why overhead uses the tipped-back angle.
- **Crouch:** the phone can't tell how high your hand is either. A standing arm only gets the paddle down to about half a metre, so a paddle pointed well down (from 30°, fully at 70°) bends your knees and lowers the body by up to 40 cm (for a 1.75 m player). The game moves you so a low ball arrives where a paddle pointed down meets it.
- **Swing:** measured by the phone's gyroscope (how fast it turns), so the arm moving on screen without a real swing doesn't count. With the mouse, it's how fast the paddle moves.
- **Center** sets which way "toward the screen" is.
- **Steps:** the phone's accelerometer, with gravity taken out and turned to face the room (forward is the way the phone pointed when you tapped Center or Recenter). A step is the phone travelling at least 30 cm forward or back (85 cm counts as two), measured from one still moment to the next, with the bump of a foot landing in it and the paddle held fairly steady. Swings, bringing the paddle back after a swing, side steps and small shuffles don't count. A counted step lights up the ▲ or ▼ like a swipe, and the phone's **⚙** Settings shows what it measured, for example "Last step: in ▲ · moved 52 cm". Phones only roughly sense where they are, so this is approximate; swiping and the keys always work. Turn it off with **Step tracking** in the phone's **⚙** Settings.
- The **sweep** also measures how far you actually rotate. If your range is small, the on-screen arm gets a small boost (up to 1.5x) so you can still reach everything.
- **Limitation:** the elbow is inferred from the paddle angle, not sensed. Pulling the phone straight toward your body without tilting it won't bend the arm on screen.

## Troubleshooting

- **Phone can't load the page:** Windows Firewall may be blocking Node. Allow it on private networks. Also check the phone is on the same Wi-Fi, not mobile data.
- **Wrong IP in the QR code** (for example with VPNs or virtual adapters): start with `$env:LAN_IP="192.168.x.x"; npm start`.
- **No motion on iPhone:** tap Connect again and allow Motion & Orientation access.
- **Paddle drifts sideways over time:** tap **⚙** on the phone, then **Recenter** while pointing at the screen.
- **Steps not counted:** step firmly with the paddle held steady in front of you (not mid-swing), then stop for a moment. Recenter (**⚙**) while pointing at the screen, since that sets which way is forward. Steps only count once the ball is in play.
- **It moves you when you didn't step:** tap **Step tracking: Off** in the phone's **⚙** Settings and swipe instead.
- **A swipe up leaves the game:** swipes that start at the very bottom edge belong to the phone (the home gesture). Swipe in the middle of the screen.
- **The volume buttons don't move you:** phones keep those for the volume and don't pass them to web pages (iPhone never; Chrome on Android neither), so the game swipes instead.
- **The other desktop can't open the game:** same as for phones, Windows Firewall must allow Node on private networks, and both computers must be on the same network (or use a tunnel, see Play online).

## Files

- `server.js`: HTTP (3000) for the monitor, HTTPS (3443) for phones, WebSocket relay, QR code, online match list and pairing
- `public/index.html`, `public/game.js`: the game (Three.js)
- `public/phone.html`, `public/phone.js`: the paddle controller
