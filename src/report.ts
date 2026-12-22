export interface Report {
  /** 0 when the check passed, 1 when it found a violation, 2 when it did not cover the code. */
  status: 0 | 1 | 2;
  text: string;
  /** Whether the trace may name the wrong call, because two calls had equal statements open. */
  isUncertain: boolean;
}

interface State {
  action: string;
  open: string[];
  running: string[];
  returned: string[];
}

const UNSUPPORTED = "unsupported: ";

const getStrings = (text: string, name: string): string[] => {
  const line = new RegExp(`^/\\\\ ${name} = <<(.*)>>$`, "m").exec(text)?.[1] ?? "";
  return [...line.matchAll(/"(?:[^"\\]|\\.)*"/g)].map((match) => JSON.parse(match[0]) as string);
};

const getStates = (output: string): State[] =>
  [...output.matchAll(/^State \d+: <(.*)>\n((?:\/\\ .*\n)+)/gm)].map((match) => ({
    action: match[1],
    open: getStrings(match[2], "openRequests"),
    running: getStrings(match[2], "running"),
    returned: getStrings(match[2], "returned"),
  }));

interface Lane {
  letter: string;
  call: string;
  /** The label of the open request. */
  open: string | undefined;
  isDone: boolean;
}

const getLetter = (index: number) => (index < 26 ? String.fromCharCode(65 + index) : `#${index + 1}`);

const withoutCopy = (label: string) => label.replace(/ \[#\d+\]$/, "");

/** Works out which call made each request. tla-ts lists requests oldest first and does not say whose they are. */
const getTimeline = (states: State[]): { text: string; isUncertain: boolean } => {
  const lanes: Lane[] = [];
  const lines: string[] = [];
  let isUncertain = false;
  for (const [index, state] of states.entries()) {
    const before = states[index - 1];
    if (before === undefined) continue;
    let actor: Lane;
    let event: string;
    let added: string[];
    if (!state.action.startsWith("CompleteRequest")) {
      const running = [...before.running];
      const started =
        [...state.running, ...state.returned.map((text) => text.replace(/ (returns|throws) .*$/s, ""))].find((call) => {
          const position = running.indexOf(call);
          if (position !== -1) running.splice(position, 1);
          return position === -1;
        }) ?? state.action;
      actor = { letter: getLetter(lanes.length), call: started, open: undefined, isDone: false };
      lanes.push(actor);
      event = "starts";
      added = state.open.slice(before.open.length);
    } else {
      const position = before.open.findIndex((_label, removed) =>
        before.open.every((label, other) => other === removed || state.open[other < removed ? other : other - 1] === label),
      );
      const label = before.open[position];
      const senders = lanes.filter((lane) => lane.open === label);
      if (new Set(senders.map((lane) => lane.call)).size > 1) isUncertain = true;
      actor = senders[0];
      actor.open = undefined;
      event = withoutCopy(label);
      added = state.open.slice(before.open.length - 1);
    }
    const notes: string[] = [];
    const returned = [...state.returned];
    const isFree = (lane: Lane) => !lane.isDone && lane.open === undefined;
    for (const text of returned) {
      const lane = [actor, ...lanes].find((other) => isFree(other) && text.startsWith(`${other.call} `));
      if (lane === undefined) continue;
      lane.isDone = true;
      notes.push(`${lane.letter} ${text.slice(lane.call.length + 1).replace(/^returns TRUE$/, "returns true").replace(/^returns FALSE$/, "returns false")}`);
    }
    // The call that acted sends its next statement. Its commit can also let waiting calls go on in the same step.
    const free = [actor, ...lanes.filter((lane) => lane !== actor)].filter(isFree);
    if (new Set(added.map(withoutCopy)).size > 1) isUncertain = true;
    for (const label of added) {
      const lane = free.shift();
      if (lane !== undefined) lane.open = label;
    }
    if (isFree(actor)) notes.push(`${actor.letter} waits for a lock`);
    lines.push(`  ${String(lines.length + 1).padStart(3)}  ${actor.letter}  ${event}${notes.map((note) => `\n          -> ${note}`).join("")}`);
  }
  if (isUncertain) lines.push("", "  Some calls sent equal statements, so this trace may give a statement to the wrong call.");
  return { text: [...lanes.map((lane) => `  ${lane.letter} = ${lane.call}`), "", ...lines].join("\n"), isUncertain };
};

const getSummary = (output: string) => {
  const states = /(\S+) distinct states found, 0 states left/.exec(output)?.[1];
  return states === undefined ? "" : ` in ${states} states`;
};

export const getReport = (status: number, output: string, errors: string): Report => {
  const skipped = output.split("\n").filter((line) => line.startsWith("tla-ts calls no "));
  const states = getStates(output);
  const { text: timeline, isUncertain } = getTimeline(states);
  const unsupported = states.at(-1)?.open.find((label) => label.startsWith(UNSUPPORTED));

  if (/^Error: Invariant Linearizable is violated/m.test(output)) {
    return {
      status: 1,
      text: `RACE: the calls ran at once, and no order of running them one at a time gives these results.\n\n${timeline}`,
      isUncertain,
    };
  }
  const invariant = /^Error: (?:Invariant|Action property|Temporal property) (\S+) (?:is|was) violated/m.exec(output)?.[1];
  if (invariant !== undefined) return { status: 1, text: `BROKEN INVARIANT: ${invariant}\n\n${timeline}`, isUncertain };
  if (unsupported !== undefined) {
    return { status: 2, text: `NOT CHECKED: ${unsupported.slice(UNSUPPORTED.length)}\n\n${timeline}`, isUncertain: false };
  }
  if (status === 0 && /^Model checking completed\. No error has been found/m.test(output)) {
    if (skipped.length > 0) {
      return { status: 2, text: `NOT CHECKED: tla-ts skipped exported functions, so races in them would not show.\n\n${skipped.join("\n")}`, isUncertain: false };
    }
    return { status: 0, text: `PASS: no race found${getSummary(output)}, with at most two calls of each function at once.`, isUncertain: false };
  }
  const details = `${errors}\n${output}`
    .split("\n")
    .filter((line) => line.trim() !== "" && !/^(TLC2|Running|Parsing|Starting|Computing|Finished|Progress|\d+\. Line)/.test(line))
    .slice(0, 25)
    .join("\n");
  const hint = Number(process.versions.node.split(".")[0]) < 24 ? `\n\nThis is Node ${process.versions.node}. Use Node 24 or later.` : "";
  return { status: 2, text: `NOT CHECKED: tla-ts stopped with status ${status}.\n\n${details}${hint}`, isUncertain: false };
};
