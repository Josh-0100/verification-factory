# Verification factory

**AI can write code in minutes. This tool makes it prove the code works before it can say "done".**

![The dashboard after a successful run: a small ship has passed every station and landed](docs/images/stations-landed.png)

## What is it?

AI coding agents are programs that write software for you. They're fast, but they'll often tell you a job is finished when nobody has checked it.

The verification factory is the checker. Think of a car factory: before a car leaves, it passes through a line of inspections, and if one fails, the car goes back to be fixed. This does the same for code:

1. An AI agent, or a person, changes some code.
2. The change goes through a line of **stations**. Each one checks something different.
3. If every station passes, the change **lands**.
4. If one fails, the line stops and the change goes to the **repair dock**. The AI is shown what went wrong and sent back to fix it.

You can watch it happen on a live, space-themed dashboard. This is what a failure looks like:

![The dashboard after a failed run: one station is red, the later ones were not reached, and the ship is at the repair dock](docs/images/stations-failed.png)

## What does each station check?

| Station | The question it asks |
| --- | --- |
| **Architecture rules** | Does the code stick to the project's own rules? |
| **Static orbit** | Can the code be read without errors, and do its tests pass? |
| **Runtime check** | Does the real app work when you start it up? |
| **Formal check** | If you try every possible order of events in a small model, does anything break? |
| **Debris sweep** | Has any clutter been left behind? |

Those are the stations this project uses to check itself. Every project chooses its own. Quick, cheap checks go first, so problems are caught early.

## Try it yourself

You don't need to know how to code. You'll type a few commands into the Terminal app, and the factory will check its own code while you watch. I've tested these steps on a Mac.

1. **Install Node**, the free program that runs it, from [nodejs.org](https://nodejs.org). You need version 22.18 or later.
2. **Download this project.** Near the top of this page, click the green **Code** button, then **Download ZIP**. Open the ZIP to unpack it.
3. **Open Terminal** and go to the folder. If it's in your Downloads, type this and press Enter:

   ```sh
   cd ~/Downloads/verification-factory-main
   ```

4. **Start the dashboard:**

   ```sh
   node bin/factory.mjs dashboard
   ```

5. Your browser should open by itself. If it doesn't, go to <http://localhost:4321>. Click **Run now** and watch the ship travel along the line. Click any station to see what it checked.

To stop, go back to Terminal and press **Ctrl + C**. To remove it, delete the folder.

You don't need `install.command` for this. That file is for people who use Claude Code, and it changes their Claude settings.

### Now break it

Leave the dashboard running, open a second Terminal window, go to the same folder as in step 3, and type:

```sh
echo "// oops" >> src/store.mjs
```

That adds a stray note to the code, and this project allows none. Click **Run now** again: the Debris sweep fails and the ship goes to the repair dock. To fix it, delete the last line of `src/store.mjs`, or download a fresh copy.

## Why I built it

I'm Josh, a Computer Science student at the University of Liverpool. I build most of my code by directing AI agents, so my job is deciding what to build and making sure it really works. "The agent said it's done" isn't evidence, so I built something that collects the evidence.

The ideas come from Lauren Tan's talk on trusting coding agents and her [pstack](https://github.com/cursor/plugins/tree/main/pstack) plugin. This project isn't affiliated with her or with Cursor.

## What it can't do

A pass means these checks passed. It doesn't prove the code is perfect, and the checks are only as good as the ones you choose. A person should still review the work. They just get evidence to look at first.

## For developers

It's a command-line tool and a local dashboard, written in JavaScript for Node, with no runtime dependencies. It plugs into [Claude Code](https://claude.com/claude-code) through a Stop hook, so Claude is sent back when it tries to finish with a failing check, up to a set number of times.

To use it on your own project:

```sh
git clone https://github.com/Josh-0100/verification-factory.git
cd verification-factory
npm link                # makes the "factory" command available

cd ~/code/my-app        # your project
factory init            # finds your lint, type and test scripts
factory run             # runs every station once
factory dashboard       # opens the live dashboard
factory hook install    # makes Claude Code run it after each change
```

Only run it on projects you trust: it runs the commands listed in that project's `factory.config.json`.

**If you're reviewing the code, start here:**

- [`src/runner.mjs`](src/runner.mjs) runs the stations, in order and in parallel.
- [`src/hook.mjs`](src/hook.mjs) decides when to send Claude back.
- [`src/checks/rules.mjs`](src/checks/rules.mjs) enforces a project's architecture rules.
- [`src/model/lost-update.mjs`](src/model/lost-update.mjs) tries every order of events to find a bug where two people overwrite each other's work.
- [`test/`](test) has the tests. Run them with `npm test`.

**More to read:**

- [Full reference](docs/reference.md): configuration, rules, evidence, the Claude Code hook, safety and limits.
- [`learn/`](learn): a course on how it all works. Download the project and open `course.html` in a browser.
- [`features/`](features): what the factory can do, feature by feature.
- [`kit/`](kit): the Claude Code skill and rules that `install.command` (macOS) sets up, along with pstack.

## Licence

[MIT](LICENSE): free to use, change and share.
