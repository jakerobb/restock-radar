// Tells the owner how a check went (README.md): every result goes to its
// Healthchecks.io check, which emails about a failure or about silence, and a
// change for the worse or the better goes to ntfy, for the phone.

const TIMEOUT_MS = 10_000;
/** While a problem lasts, ntfy is told again this often. Must be under the 12 hours ntfy keeps messages. */
const REPEAT_MS = 4 * 3_600_000;

async function post(url: string, body: string, headers: Record<string, string> = {}): Promise<void> {
  const res = await fetch(url, { method: 'POST', body, headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`answered ${res.status}`);
  }
}

/** Pings the check's URL, or its /fail, trying three times. The URL is a secret: never log it. */
export async function ping(url: string, problems: string[], pause = 2_000): Promise<boolean> {
  const target = problems.length > 0 ? `${url.replace(/\/$/, '')}/fail` : url;
  for (let attempt = 1; ; attempt++) {
    try {
      await post(target, problems.join('\n') || 'OK');
      return true;
    } catch (err) {
      // By name or status only: a fetch error's own text can hold the address.
      const why = err instanceof Error && err.message.startsWith('answered') ? err.message : 'no answer';
      console.error(`Healthchecks.io ping ${attempt} of 3 failed: ${why}`);
      if (attempt === 3) {
        return false;
      }
      await new Promise((r) => setTimeout(r, pause));
    }
  }
}

export interface Topic {
  /** The topic's URL: https://ntfy.example/topic. */
  url: string;
  /** The titles of this check's messages, which is how it finds its last one. */
  down: string;
  up: string;
  /** Where tapping the message goes. */
  click: string;
}

interface Message {
  event: string;
  time: number;
  title?: string;
}

/**
 * This check's last message on the topic. Each run is a new pod that remembers
 * nothing, and ntfy keeps the last 12 hours, so the topic is the memory.
 */
async function lastMessage(topic: Topic): Promise<Message | undefined> {
  const res = await fetch(`${topic.url}/json?poll=1&since=12h`, { signal: AbortSignal.timeout(TIMEOUT_MS) });
  if (!res.ok) {
    throw new Error(`answered ${res.status}`);
  }
  return (await res.text())
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line) as Message)
    .filter((m) => m.event === 'message' && (m.title === topic.down || m.title === topic.up))
    .at(-1);
}

/** Posts when a problem starts, every 4 hours while it lasts, and when it ends. False when it should have and couldn't. */
export async function notify(topic: Topic, problems: string[], now = new Date()): Promise<boolean> {
  let last: Message | undefined;
  try {
    last = await lastMessage(topic);
  } catch (err) {
    // Without it, a problem is better told twice than not at all.
    console.error('Reading ntfy failed:', err);
  }
  const wasDown = last?.title === topic.down;
  try {
    if (problems.length > 0) {
      if (wasDown && now.getTime() - last!.time * 1000 < REPEAT_MS) {
        console.log('ntfy has been told already');
        return true;
      }
      // ntfy takes at most 4 KB.
      await post(topic.url, problems.join('\n').slice(0, 1_500), {
        Title: topic.down,
        Priority: 'high',
        Tags: 'rotating_light',
        Click: topic.click,
      });
    } else if (wasDown) {
      await post(topic.url, 'The check passes again.', {
        Title: topic.up,
        Tags: 'white_check_mark',
        Click: topic.click,
      });
    }
    return true;
  } catch (err) {
    console.error('Posting to ntfy failed:', err);
    return false;
  }
}
