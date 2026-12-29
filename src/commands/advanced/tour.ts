import type { Ctx } from '../../shell/context';

const STEPS: Array<{ title: string; text: string; tryIt?: string }> = [
  {
    title: 'Look around',
    text: 'This is a cmd-style terminal. Type a command and press Enter. Files live inside this browser, not on a server.',
    tryIt: 'dir',
  },
  {
    title: 'Make a folder',
    text: "Folders can be nested; missing parents are created for you. 'md' is short for make directory.",
    tryIt: 'md practice',
  },
  {
    title: 'Make and edit a file',
    text: "notepad opens a simple editor. Type some words, press Ctrl+S to save, and Esc to close. nano edits inside the terminal instead.",
    tryIt: 'notepad practice\\hello.txt',
  },
  {
    title: 'Find things',
    text: "search looks through folder names below where you are. findstr looks inside a text file.",
    tryIt: 'search hello',
  },
  {
    title: 'Check your space and save a backup',
    text: "space shows how much room is left. backup saves everything as one zip in your computer's Downloads folder.",
    tryIt: 'space',
  },
];

/** Five-step guided lesson, only when the user asks for it. */
export default {
  async run(ctx: Ctx): Promise<number> {
    ctx.out('The XZvac tour: five short steps. Nothing runs unless you type it.\n');
    for (let i = 0; i < STEPS.length; i++) {
      const step = STEPS[i]!;
      ctx.out(`\nStep ${i + 1} of ${STEPS.length}: ${step.title}\n  ${step.text}\n`);
      if (step.tryIt) ctx.out(`  Try typing: ${step.tryIt}\n`);
      const answer = await ctx.ui.promptLine(i === STEPS.length - 1 ? 'Press Enter to finish (or type q to stop): ' : 'Press Enter for the next step (or type q to stop): ');
      if (answer.trim().toLowerCase() === 'q') {
        ctx.out('Tour stopped. Type it again any time.\n');
        return 0;
      }
    }
    ctx.out("\nThat's the tour. Type 'help' to see every command.\n");
    return 0;
  },
};
