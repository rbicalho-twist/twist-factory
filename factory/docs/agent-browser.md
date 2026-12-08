# Running the app and taking screenshots

This is the factory's guide for agents. You use `agent-browser`, a
command-line browser, to look at the app you are changing and to save
screenshots of it. Every factory machine has it.

Three environment variables tell you where things are:

| Variable   | What it is                                                      |
| ---------- | --------------------------------------------------------------- |
| `$APP_URL` | Where your dev server serves the app: `http://localhost:$PORT`. |
| `$PORT`    | The port your dev server must use. No other job uses it.        |
| `$RUN_DIR` | Your job's run dir. Screenshots go in `$RUN_DIR/evidence/`.     |

`AGENT_BROWSER_SESSION` is set too, so your browser is your own. Leave it.

## 1. Start the dev server

Your prompt gives the exact command, with the port filled in. Run it in the
background and keep its output, so you can read errors:

```sh
<the dev server command from your prompt> > "$RUN_DIR/dev-server.log" 2>&1 &
```

Wait until it answers before you open a page:

```sh
for i in $(seq 1 60); do curl -fsS -o /dev/null "$APP_URL" && break; sleep 2; done
```

If it never answers, read `$RUN_DIR/dev-server.log`. Do not try another port:
the factory chose this one so you never land on someone else's app.

## 2. Look at a page

```sh
agent-browser open "$APP_URL/some/path"
agent-browser wait --load networkidle
agent-browser snapshot -i          # the interactive elements, with @refs
agent-browser click @e3            # act on a ref from the snapshot
agent-browser fill @e5 "some text"
agent-browser get text "h1"
agent-browser errors               # page errors; check these before a screenshot
agent-browser console
```

`agent-browser --help` lists every command, and
`agent-browser skills get core` has worked examples.

## 3. Save screenshots

Screenshots are PNGs in `$RUN_DIR/evidence/`:

```sh
mkdir -p "$RUN_DIR/evidence"
agent-browser screenshot "$RUN_DIR/evidence/before.png"
agent-browser screenshot --full "$RUN_DIR/evidence/after.png"   # the whole page
agent-browser screenshot "#settings-form" "$RUN_DIR/evidence/after-form.png"  # one element
```

Take the before screenshot first, while the code is still as the ticket found
it, and the after screenshot of the same page in the same state once your
change is in. When the change shows at a narrow width too, set the viewport
and take a pair there as well:

```sh
agent-browser set viewport 390 844
```

Open each screenshot and look at it before you reference it. A blank page, a
spinner or an error overlay is not evidence.

## 4. Clean up

```sh
agent-browser close
kill $(lsof -ti "tcp:$PORT") 2>/dev/null   # the dev server on your port
```

The factory kills anything you leave running when the job ends, but a server
left up keeps your port busy until then.
