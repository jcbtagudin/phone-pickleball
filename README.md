# Phone Pickleball

The monitor runs the court. Your phone is the paddle.

[![A pickleball court on the big screen, with a paddle and the phone that moves it](public/media/share.jpg)](https://pickleball.johntagudin.com)

**Play it: https://pickleball.johntagudin.com**

Free, in the browser, nothing to install. Play the computer, a friend far away, or warm up with a ball machine. Made by [John Tagudin](https://johntagudin.com) in plain JavaScript, with [three.js](https://threejs.org) drawing the court. A phone knows how it's turned but not where it is: [How the tracking works](#how-the-tracking-works) explains how it becomes a paddle anyway.

## Play on the website

Pick who you play, scan the code, swing:

1. On a computer (or a smart TV's browser), open the site and pick **Play the computer** or **Play a friend online**. The game page asks the same, "Who's across the net?": **The computer**, **A friend** or **The ball machine** (a warm-up, see below). The arrow keys and Enter work there too, on a keyboard or a TV's remote.
2. Scan the paddle on the screen with your phone: the QR code is on its face. No app, no sign-up, no certificate warning, and any network works. With the phone on the **same Wi-Fi** as the screen, the paddle talks to the screen directly, which is quickest. How good the computer is (Easy, Normal, Pro) is set on the same screen.
3. Set up on the phone, three short steps with a progress bar: your height and hand, **Center** (arm straight, point at the screen), then **Start** and swing big circles with your arm straight.
4. Tap **Play**.

While you play, the phone shows only the court: swipe up to move up, swipe down to move back, and the Net / Mid / Baseline ladder shows where you are. Everything else is behind the small **⚙** at the top right: Recenter, the score, step tracking, hit zone, hit guide, New match and Recalibrate.

**Started over on the big screen, or picked another game?** It has a new code then. Scan it from the phone page you already have open, not the camera app: **⚙ → Join another screen** (or **Scan the code** when the phone says the big screen's game closed), and point the phone at the QR code. Your height, hand and arm carry over: tap **Center**, then **Play**.

**The match pauses when your phone drops out:** its connection closes, or it sends no paddle readings for 2.5 seconds (the screen went off, or another app came to the front). The point being played is cancelled and played again from the same serve, the score stays, and no one serves until the phone is back. Wake it up, or let it reconnect by itself, and the monitor says **Back on!** (the CPU waits 3 seconds before serving). If the connection closed, the monitor goes back to the code to scan and says the match is paused. A phone that opened the page again goes through the setup and taps **Play**. Against the computer, **No phone? Use the mouse** also carries on.

No phone? Click **No phone? Use the mouse** on the start screen, or press **M**.

Links: `/play?vs=cpu`, `/play?vs=friend` and `/play?vs=train` open the game at that choice (the home page uses them), `/play?join=CODE` joins a friend's match.

## Training: the ball machine

A warm-up before a match, and a workout in disguise. No opponent: a ball machine at the far end fires one ball after another, and you swing at every one.

Pick **The ball machine** on the start screen, press **T** on the monitor at any time, or tap **Training** in the phone's **⚙** Settings. The same again goes back to a match against the computer.

The warm-up is eight drills, 70 balls, about five minutes:

| Drill | Balls | Where you stand | The swing |
|---|---|---|---|
| Soft touch | 8 | Net | Short and soft: drop it just over the net |
| Volleys | 8 | Net | Punch it out of the air, before it bounces |
| Forehand drives | 8 | Baseline | Big and strong: land it deep |
| Backhand drives | 8 | Baseline | Across your body, strong and deep |
| Side to side | 10 | Baseline | Wide one side, wide the other |
| Soft, then strong | 10 | Net, then baseline | A soft one, then a strong one, round again |
| Overheads | 6 | Mid-court | Paddle up, swing down hard |
| Mix it up | 12 | Anywhere | Any of the above, in any order |

- The drill moves you to the right spot, and the machine rolls up or back to fire from the right place. Its lamp goes orange and it beeps just before each ball.
- **The green patch** on the far court (with a low green ribbon round it) is where the ball should land. Each ball gets a dot in the corner at the top left: a green ring **on target**, yellow **in** (over the net and in the court, but not in the green), a small red one a miss. Yellow and red come with a word on what to change, such as "softer, drop it shorter" or "swing harder, hit it deeper". A ring shows where your ball landed.
- **Easy / Normal / Pro** (next to the QR code, or keys 1, 2, 3) set the machine: how fast the balls come and how short the rest between them is.
- **N** skips to the next drill. **R**, a hard swing after the last drill, or **Restart warm-up** on the phone starts again. The end shows balls in, balls on target, your fastest swing and the time.
- Hit zone, hit guide, the mouse and the pause when the phone drops out all work as in a match. Being matched with a friend online ends the warm-up.

## Play a friend online

Two people, each at their own computer with their own phone (or the mouse), play each other from anywhere.

1. One player picks **A friend**, clicks **Get a link to send**, then **Copy link** and sends it. The friend opens the link and is matched straight away. Or the friend picks **A friend** too and clicks **Join** next to the host's name under **Waiting for an opponent now**, or types the 5-character code.
2. Each player connects a paddle as usual: scan the paddle on **your own** screen (it's beside the link), set up, tap **Play**. Or click **No phone? Use the mouse**. The match starts once both are ready, and the host serves first.
3. **R**, a hard swing after the last point, or **New match** in the phone's **⚙** Settings starts a rematch. So does the button on the results screen: **Play again** for the host, **Ask for a rematch** for the friend. **Leave the match** on the start and results screens, or **Leave** in the online panel, ends it. **Cancel** while hosting stops hosting.

While you host you can play the computer: your friend can still join, and **O** shows the link again. During a match, **O** shows or hides the online panel, with the delay to your friend ("33 ms away"). The score shows their name.

Each desktop runs the rally itself. Whoever hits the ball sends where it's going, and the player it's heading to makes the call (in, out, net, missed). A friend far away only delays when you see their shot, never your own swing.

If either phone drops out, both screens pause (the other one says "Waiting for Ann's phone") and the match carries on when it's back, as above.

## Run it on your own computer

Your computer runs the game server itself, for phones and desktops on the same Wi-Fi. You need [Node.js](https://nodejs.org) 22.12 or newer. Once it's installed, it works without internet.

```sh
git clone https://github.com/jcbtagudin/phone-pickleball
cd phone-pickleball
npm install
npm start
```

1. Open **http://localhost:3000** on the computer connected to the monitor.
2. Put your phone on the **same Wi-Fi** and scan the QR code.
3. The phone page uses this computer's own self-signed certificate. Tap **Advanced → Proceed** once.
4. Calibrate and play as above.

For an online match here, host one and send the link (it looks like http://192.168.x.x:3000/?join=AB12C). The other desktop has to be on the same network.

## The website (Cloudflare)

The site runs on Cloudflare Workers. The pages are plain files. The game server is in `worker/`: each game (a monitor and its phone) gets its own small server, a Durable Object named by its game code and created close to that monitor, and one more keeps the list of open matches.

- **Update the site** after changing the game: `npm run deploy`. It builds `dist/` from `public/` and uploads it. On another computer, run `npx wrangler login` once first, and make the `.env` file described below.
- **Try the website version locally:** `npm run web`, then open http://localhost:8787.
- **A copy of your own:** `routes` in `wrangler.jsonc` is this site's address. Put your own domain there (it has to be on your Cloudflare account), or take the line out to get a `.workers.dev` address. Then `npx wrangler login` once, and `npm run deploy`. The game hands out phone and share links on whatever address it was opened on. The Buy Me a Coffee buttons go to John's page, so change those as well (see below).
- **More than one Cloudflare account:** if your login can reach several, name the one to use in a file called `.env`, with the line `CLOUDFLARE_ACCOUNT_ID=…`. Git ignores that file, so it stays on your computer.
- **What a copy costs:** nothing to start with. Cloudflare's free plan allows 100,000 requests a day, and the pages themselves don't count. What counts is game traffic through the server, where 20 messages make one request. A phone on the same Wi-Fi as its screen sends almost nothing through it (it talks to the screen directly). An online match sends about 70 messages a second, about 12,600 requests an hour, and so does a phone that can't link directly (on mobile data, for example). Past the limit the game server stops until midnight UTC. The Workers Paid plan ($5 a month) raises it to millions.

## Controls

| Action | How |
|---|---|
| Move | Side to side and back: automatic, your player runs to the ball. Up the court: you choose, see the next row |
| Court position | Every point starts at the baseline. **Swipe your thumb up the phone screen** (toward the monitor) to move up: once to mid-court, twice to the net (just behind the kitchen line). Swipe down to move back. Anywhere on the play screen works, so you don't have to look. A swipe counts as soon as your thumb has moved a little, without lifting it (a thumb resting on the screen can swipe too). One stroke is one step: pause, turn back or lift your thumb for the next. A slow slide, or a swipe in the middle of a swing, doesn't count. The ▲ or ▼ lights up and the Net / Mid / Baseline ladder moves at once. Swipe whenever you like. Waiting for their serve, you walk up right away. Serving, you move up after your serve. A ball already on its way that has to bounce (the serve, the return, a low ball) you still meet where it lands, then you move up; the monitor says "after this shot". A step between points counts for the next point. You can also tap **Net / Mid / Baseline** on the phone, take a real step toward the screen (see **Steps** below), press **W / S** (or **↑ / ↓**) on the monitor, or scroll the mouse wheel when playing with the mouse. The little court in the monitor's bottom left corner shows where you are |
| Volley | Up the court your player takes the ball in the air, before it bounces. Not the serve or the return of serve: those two must bounce first (the two-bounce rule) |
| Smash | A high ball hit hard with the paddle up: tip the paddle back past straight up, then swing it down hard. It counts above about 1.6 m (1.4 m near the net, scaled to your height); the ball goes off at around 80–95 km/h, the screen shakes and the phone gives a big double buzz. Smash from mid-court or the net. At the baseline the hit guide tells you to step in. The guide says **Paddle up** while a smash ball comes, then **SMASH!** |
| Paddle in close | Pull the phone in to your body. The paddle comes in with it and the arm bends (see it in the chase view, **V**: first person shows no arms), whichever way it points (paddle up in front of your chest is the ready position), at any speed from a snap to a slow two-second draw. In first person, a paddle this close to your eyes turns see-through, so it never hides the ball |
| Reach | Push the phone out. The arm straightens along the paddle, wherever it points: out to the side, down, or straight up above your head (out of view in first person, as it would be; tipped back for a smash, the camera looks up at it). A swing straightens it while it lasts, then it goes back to how you held it. With the mouse: the top of the screen reaches overhead |
| Reach overhead (phones without an accelerometer) | Tip the paddle back past straight up, top leaning toward you, as if cocking it behind your head. The arm rises above your head |
| Low balls | Point the paddle further down, past about 30°. Your knees bend, lowering the whole body (and the first-person camera), so the paddle gets down to a ball near the ground: about 0.4 m high pointing 55° down, about 0.1 m pointing straight down. With the mouse: the bottom of the screen |
| Hit | Swing the phone through the ball (fast swings also straighten the arm). You have to swing: a paddle held still lets the ball through |
| Hit zone | Pick **Large / Normal / Small / Tiny** in the phone's **⚙** Settings, or press **H** (or **−** / **+**) on the monitor. It's remembered. See the table below |
| Hit guide | **G** on the monitor or **Hit guide** in the phone's **⚙** Settings turns it on or off. A ring marks where your paddle should meet the ball (green when your paddle is there), an outer ring closes in with a countdown in seconds until **SWING!**, the ball glows once it's in reach, and shots going out say "let it go" |
| Power | Swing speed (phone gyroscope) |
| Feel | The phone buzzes every time you hit the ball, longer for harder hits, a big double buzz for a smash, and a short tick when a swipe or a step moves you. iPhones don't let web pages vibrate; on iOS 17.4 to 26.4 you get a light tap instead, later versions give nothing |
| Direction | Timing: meet it early = cross-court, late = down the line |
| Serve | It has to land in the box diagonally across from the server, past the kitchen. The kitchen's line counts as the kitchen, the other lines are good; anywhere else is a fault and the other side's point. Your serve is aimed into that box for you, and your timing picks the spot across it. A hard swing that meets the ball badly can still miss |
| Lob | Turn the screen toward the sky at contact |
| Recenter | Tap **⚙** on the phone, arm straight, point it at the screen, tap **Recenter** (fixes drift). You're straight back on the court |
| Camera | **V** on the monitor: first person (default) or chase view. First person shows only the paddle, no arms, so nothing gets between you and the ball |
| View | How much the camera takes in: pick **Normal / Wide / Wider / Widest** (66° / 74° / 82° / 90° top to bottom) in the phone's **⚙** Settings, or press **[** / **]** on the monitor. It's remembered. Wider shows more above you and to the sides, with everything a little smaller. In any view, the first-person camera looks up when a high ball (a smash chance, a lob) comes, to keep it on screen |
| Graphics | **Low / Medium / High** in the phone's **⚙** Settings, or press **Q** on the monitor. It's remembered. The game picks one by itself — a smart TV, a TV stick or anything else with a phone-sized graphics chip gets **Low** — and quietly eases it down further while you play if the frames are slow, so you shouldn't have to touch it. **Low** draws about 720p and lets the screen scale that up to fill itself, drops the smoothing and the shadow maps (a soft disc under the ball and the players stands in, so you can still judge depth), uses simpler materials, and holds a steady 30 frames a second, which a TV manages far better than it manages a wobbling 45. The paddle, the physics and the camera keep running at full speed whatever the setting, so a swing is judged just as finely. The monitor's settings (**Esc**) show the tier, and at the bottom, next to **Picture**, the size actually being drawn |
| Venue | **Outdoor** or **Indoor arena**, in the corner of the start screen, **Venue** in the phone's **⚙** Settings (a tap switches to the other one), or press **L** on the monitor (or open the page with `?venue=indoor` on the end). It's remembered. **Outdoor** is the park court: grass, a chain-link fence, trees and a few slow, faint clouds, kept away from the sky above the far court where the ball flies. **Indoor arena** is a tournament hall: stands full of people round the court who sway in their seats and cheer each point (louder for a long rally or a smash, loudest for the match), sponsor boards with netting above them on the fence line, a lighting rig over the court and dark walls. The far end is kept dark and plain so the ball stands out against it |
| Scoreboard | The score is on a scoreboard in the scene, so you see it from first person: outdoors on posts behind the far fence, indoors hung from the roof over the far end, both above any ball. It shows both scores, a dot by the server and a line under them: **YOUR SERVE**, **CPU SERVES**, **POINT YOU**, **MATCH POINT**, **YOU WIN**. In training it shows the balls in, out of those fired, and the drill. The small score in the monitor's top left corner fades out while the board is on screen and big enough to read, so it never sits over it, and comes back when the camera turns away (a lob, a smash) |
| Ball | A neon yellow outdoor ball: 40 round holes, no print, its inside showing a darker yellow through them. It turns as it flies, topspin on a drive and backspin on a soft ball (a dink, a drop), slower than a real one spins: any faster and it would seem to turn backwards on screen |
| Sound | Made by the game itself, nothing to download (`public/sounds.js`): the paddle's pop (sharper and louder the harder the shot; a serve, an underhand stroke, stays a moderate pop however hard you swing), the ball on the court, into the net, into the fence, and the ball machine firing. Each sound comes from where it happens: left or right as you look, and quieter, duller and with more of the court's echo the further away it is, so their shots sound far off and yours right in your hand. A browser only lets a page play sound once you've clicked it or pressed a key, so if you play from the phone alone, the monitor asks for that as the match starts: click or press any key on it (a TV remote's OK works) |
| CPU level | **Easy / Normal / Pro** next to the QR code, or keys 1, 2, 3 on the monitor: how fast and accurate the opponent is. The CPU also pops some balls up (your smash chances; most on easy), lobs you when you come to the net (most on pro), hits at your feet when you're up close, and now and then gets its paddle on a smash and pops it back up (more often on pro). **Pro smashes too:** most of your lobs and other high balls it gets under, out of the air (never the serve or the return, which must bounce), hits down hard and short into your court at around 60–80 km/h, mostly away from you and sometimes straight at you. **SMASH!** flashes up near the top, out of the ball's way |
| New match | **R** on the monitor or **New match** in the phone's **⚙** Settings. After the last point: **Play again**, **R** or a hard swing. **Change opponent** goes back to the start screen |
| Training | **T** on the monitor or **Training** in the phone's **⚙** Settings: the ball machine in place of a match. **N** skips a drill |
| Online | **O** on the monitor: host, join or leave a match against another desktop (see above) |
| Settings on the monitor | **Esc**, or the button in the top right corner: the computer's level, hit zone, hit guide, camera, view, court and graphics, each with its key beside it, and below them new match, warm up, play online and change opponent. **Esc** again closes it |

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

A phone reports its rotation accurately, its position only roughly. The paddle turns exactly as the phone does; where it is comes from an arm (shoulder, elbow, hand, paddle):

- **Rotation:** one to one, with no stretching and no limits. On Android the phone's orientation sensor sends a quaternion; elsewhere it is built from the three deviceorientation angles on the phone, so they don't wobble near upright. The monitor carries the paddle ahead along the way the phone was turning, for as long as the reading took to arrive (half the round trip the phone measures, at most 80 ms), so it isn't behind on a fast swing. A sudden stop overshoots by that much, for that long.
- **Where your hand is:** the phone adds up its own acceleration (gravity taken out, turned to face the room) into the distance it travels, from one still moment to the next. The part of a move in and out along the arm (from pulled in to your chest to the arm straight out along the paddle) sets the reach; the rest of it, to the side and up and down, moves the hand straight there. So the paddle goes where the phone goes: slide the phone sideways or lift it without turning it and the paddle slides and lifts with it, and a turn of the wrist turns the paddle where it is, without swinging the arm round. The hand can't go further from your shoulder than your arm is long, or into your chest, so pushing all the way out (or pulling all the way in) clears any error there. How far in and out that is comes from your height and arm length, so there's nothing to measure for it. A quick pull in tips the phone up fast (300–450°/s), and that is still measured. Turning faster than about 500°/s is a swing: the readings are too big to add up, so the arm straightens while it lasts and the hand follows it, and afterwards the arm and hand go back to how you held them before that movement (most swings end where they began). The count starts again once the phone is still, so the phone slowing down after a swing doesn't count as a move back. At each still moment the speed the count has left over is error: it goes back to zero and the distance it added comes off. If much is left over (the count went wrong, say the sensor's zero shifted), that whole movement doesn't count, and a knock that jolts the phone faster than a hand moves it doesn't either. A step taken with the phone in hand (see **Steps**) gives back what it moved the hand. **Center** and **Recenter** set the arm straight. The big circles of the setup go on too long to count, so they're taken as one long swing with the arm straight, and the count goes on from the next short stop. If there's no stop (you bring the phone straight in to tap **Play**, which shows because it's tipped up), the hand is taken to be where it was when you tapped **Start**.
- **Arm length:** measured during the 360° sweep. When you swing in circles, the phone is pushed outward along its long axis by (arm length × spin²), so dividing that acceleration by the spin rate squared gives the distance from your shoulder. If the phone doesn't report that acceleration, or the swing was too slow, the game estimates it from your height (about 44% of height, shoulder to grip).
- **Elbow:** the phone's top edge is the paddle direction, and the hand sits between pulled in (in front of your chest) and straight out along it, by the reach. A backhand reach goes across in front of the chest. The elbow is then solved with two-bone IK. A phone without an accelerometer has no reach, so there the hand is guessed from the paddle angle: tilted up means tucked in front of your chest, tipped back past vertical means raised overhead, out or down means a straight arm, across the body a bent backhand.
- **Crouch:** the phone can't tell how high your hand is either. A standing arm only gets the paddle down to about half a metre, so a paddle pointed well down (from 30°, fully at 70°) bends your knees and lowers the body by up to 40 cm (for a 1.75 m player). The game moves you so a low ball arrives where a paddle pointed down meets it.
- **Swing:** measured by the phone's gyroscope (how fast it turns), so the arm moving on screen without a real swing doesn't count. With the mouse, it's how fast the paddle moves.
- **Center** sets which way "toward the screen" is.
- **Steps:** the phone's accelerometer, with gravity taken out and turned to face the room (forward is the way the phone pointed when you tapped Center or Recenter). A step is the phone travelling at least 30 cm forward or back (85 cm counts as two), measured from one still moment to the next, with the bump of a foot landing in it and the paddle held fairly steady. Swings, bringing the paddle back after a swing, side steps and small shuffles don't count. Pulling the phone in to your chest or pushing it out can feel the same to the phone, so the monitor decides: it is a step if the phone ends up as high as it started (your head bobs and comes back, while your hand drops coming in to your chest and rises going out), or if it went further than your arm could have taken it. Otherwise it was your arm, and the arm bends or straightens instead. A counted step lights up the ▲ or ▼ like a swipe and the phone buzzes once the monitor takes it, and the phone's **⚙** Settings shows what it measured, for example "Last step: in ▲ · moved 52 cm". Phones only roughly sense where they are, so this is approximate; swiping and the keys always work. Turn it off with **Step tracking** in the phone's **⚙** Settings.
- **Limitation:** the distance the phone travels is reckoned from its acceleration, not seen, so it is approximate: in tests on simulated phone readings, a pull in to the chest (a snap of a third of a second up to a two-second draw, the paddle level or tipped up) puts the hand within about 2–18 cm of where it really is, closest for quick moves; slower still, less exactly. Pushing all the way out (or pulling all the way in) and Recenter clear what is left. A quick pull in that keeps the paddle level and drops only a few centimetres can still pass for a step back. Going lower than a standing arm reaches is the knees' job (see **Crouch**).

## Troubleshooting

- **Phone can't load the page:** Windows Firewall may be blocking Node. Allow it on private networks. Also check the phone is on the same Wi-Fi, not mobile data.
- **Wrong IP in the QR code** (for example with VPNs or virtual adapters): start with `$env:LAN_IP="192.168.x.x"; npm start` (on a Mac or Linux, `LAN_IP=192.168.x.x npm start`).
- **No motion on iPhone:** tap Connect again and allow Motion & Orientation access.
- **Paddle drifts sideways over time:** tap **⚙** on the phone, then **Recenter** while pointing at the screen.
- **Steps not counted:** step firmly with the paddle held steady in front of you at the same height (not mid-swing), then stop for a moment. Recenter (**⚙**) while pointing at the screen, since that sets which way is forward.
- **Swiped, but your player didn't move up yet:** the ball on its way has to bounce first (the monitor says "after this shot"), or you're about to serve ("after your serve"). The ladder on the phone already shows your new spot, and you move as soon as the shot is played.
- **The match paused by itself:** the phone stopped sending for a moment: its screen went off, another app came to the front, or it lost its connection. Wake it up (or scan the code again if the monitor shows it) and the point is played again.
- **Laggy paddle on the website:** put the phone on the same Wi-Fi as the screen. The delay in the phone's **⚙** Settings says ", direct" when the phone talks to the screen directly.
- **The picture stutters on a smart TV:** a TV puts a phone-sized graphics chip behind a very large screen, so the game should pick **Low** graphics by itself and ease down from there. If it didn't recognise the TV, set **Graphics: Low** in the phone's **⚙** Settings, press **Q** on the monitor, or open the page with `?gfx=low` on the end. The monitor's settings (**Esc**) show what it settled on, and the size it is drawing next to **Picture** at the bottom; if it's already on **Low** and it still stutters, leave it a few seconds and it will step down again on its own.
- **It moves you when you didn't step:** tap **Step tracking: Off** in the phone's **⚙** Settings and swipe instead.
- **The arm doesn't bend when you pull the phone in:** first person shows no arms, so look in the chase view (**V**). Reload the phone page after an update. Pull in and hold still for a moment, letting the paddle tip up as it comes in. If the paddle is too close or too far out, tap **⚙**, then **Recenter** with your arm straight.
- **A swipe up leaves the game:** swipes that start at the very bottom edge belong to the phone (the home gesture). Swipe in the middle of the screen.
- **The volume buttons don't move you:** phones keep those for the volume and don't pass them to web pages (iPhone never; Chrome on Android neither), so the game swipes instead.
- **The other desktop can't open the game** (on your own computer): same as for phones, Windows Firewall must allow Node on private networks, and both computers must be on the same network. From further away, play on the website.

## Buy me a coffee

Both pages have the Buy Me a Coffee button, and their round widget in the bottom right corner, for https://www.buymeacoffee.com/johntagudin:

- **Home page** (`public/home.html`): the button at the top and in the yellow card, and the widget.
- **Game page** (`public/index.html`): the button on the start screen, in the settings and in the yellow strip under every result. That strip also has a QR code to the same page, for a TV. The widget shows on the start and results screens and is put away while you play.

The button is a picture from their site and the widget is their script. Without internet, or behind an ad blocker, the pages show a plain yellow button instead and the game doesn't wait for either. To change the address, search both files for `johntagudin`; the QR code is a drawing in `public/index.html` (`scanTip`) and has to be made again.

## Files

- `public/index.html`, `public/game.js`: the game (Three.js). On the website it's at `/play`
- `public/sounds.js`: the game's sounds, made in the browser. `public/venue.js`: the outdoor clouds, the indoor arena and the scoreboard
- `public/phone.html`, `public/phone.js`: the paddle controller. `public/qr-scan.js`: reads a QR code from the camera where the phone's browser can't (iPhones), for **Join another screen**
- `public/home.html`, `public/404.html`: the website's home page and its page-not-found
- `public/media/`: the clips and pictures on the home page, all taken from the game. `share.jpg` is the picture that comes with a shared link
- `server.js`: the game server on your own computer. HTTP (3000) for the monitor, HTTPS (3443) for phones, WebSocket relay, QR code, online match list and pairing
- `worker/`: the game server on the website (Cloudflare Workers). `index.js` routes connections, `room.js` is one game, `lobby.js` the open matches, `protocol.js` what each side may send (shared with `server.js`), `qr.js` the QR code
- `wrangler.jsonc`, `scripts/build-site.mjs`: the website's Cloudflare settings and its build

## License

© 2026 John Tagudin. You're welcome to read the code and to run a copy for yourself and your friends. It has no open-source license, so please ask before using it in anything else.
