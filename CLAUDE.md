# Working on agentx

agentx is a terminal app for running a software factory of AI agents. The [README](README.md) says what it does, the [user guide](docs/GUIDE.md) how to use it, and the [design](docs/DESIGN.md) why it is built this way.

## Before you push

```sh
npm run typecheck
npm test
```

GitHub checks every push to a pull request that is not a draft, but it takes a few minutes, so run both yourself first. Two tests in `test/claude.test.ts` fail on a machine without bubblewrap. That is the machine, not the change.

## When a build touches the UI

Anything that changes what a screen shows, such as text, layout, keys, or colours in `src/ui`, also updates the pictures:

1. Find the pictures that show the screen: `grep -n "images/" docs/GUIDE.md README.md`.
2. Retake them with `npm run pictures`. Each picture is drawn by a test in `test/pictures/*.picture.tsx` and saved in `docs/images`. It needs Chrome or Chromium, and the font JetBrains Mono. With another font, the lines of the boxes have gaps.
3. For a new screen, add a `*.picture.tsx` file beside the others, and put the picture in the guide where the screen is explained.
4. Open every picture that changed and look at it. Text must not be cut off, and the numbers must be the example ones of the made-up shop.
5. Commit the pictures and the text of the guide in the same pull request as the change.

A picture of a screen that was not retaken is worse than none, because it shows something that is not there.

## Documentation

- Write for the user, in plain words and short sentences. The guide says what to do, and the design says what was decided and why.
- A change that the user can see or set goes in `docs/GUIDE.md`. A decision with a reason goes in `docs/DESIGN.md`, with its date.
- Remove what is no longer true instead of adding a note beside it. Do not keep a section for something that does not exist any more.
- Documents, wiki pages, and comments take agentx's shorter way (`docsOnly`): no tests and no security review, but the run is still recorded.
