import { contentHash, hexToBytes, seedAddress } from "agent-envelope-sdk";
import { checkpointFor, createEventRecorder, verifyEventJournal } from "agent-envelope-assurance-sdk";

export const ASSURANCE_KEY = "agentenvelope:cold-chain-assurance:v1";

// The executor's lock serializes all writes. This identity is local to the browser demo.
export function createColdChainAssurance(storage) {
  let recordingError = "";
  const empty = { records: [], checkpoint: null, reporterAddress: null };
  let verified = { raw: null, summary: empty };
  const decode = raw => {
    if (raw === null) return null;
    const state = JSON.parse(raw);
    if (state === null) return null;
    if (typeof state?.chainId !== "string" || !/^0x[a-f0-9]{64}$/u.test(state.reporterSeed) || !state.journal) {
      throw new Error("Invalid local Assurance journal");
    }
    return state;
  };

  return {
    async report(event, subject) {
      try {
        const previous = decode(storage.getItem(ASSURANCE_KEY));
        const chainId = previous?.chainId ?? `cold_chain_${crypto.randomUUID()}`;
        const reporterSeed = previous?.reporterSeed ?? "0x" + Array.from(crypto.getRandomValues(new Uint8Array(32)),
          byte => byte.toString(16).padStart(2, "0")).join("");
        const recorder = createEventRecorder({
          chainId,
          reporterSeed: hexToBytes(reporterSeed),
          store: {
            read: () => previous?.journal ?? null,
            update(change) {
              const journal = change(previous?.journal ?? null);
              storage.setItem(ASSURANCE_KEY, JSON.stringify({ chainId, reporterSeed, journal }));
              return journal;
            },
          },
        });
        await recorder.record({ ...event, subjectDigest: contentHash(subject), eventId: crypto.randomUUID() });
      } catch (error) {
        // A recording failure is shown as an evidence gap. The host still decides the action.
        recordingError = error.message;
      }
    },
    snapshot() {
      try {
        const raw = storage.getItem(ASSURANCE_KEY);
        if (raw !== verified.raw) {
          const state = decode(raw);
          let summary = empty;
          if (state) {
            const { chainId, journal } = state;
            const reporterAddress = seedAddress(hexToBytes(state.reporterSeed));
            if (!verifyEventJournal(journal, { chainId, reporterAddress })) throw new Error("Assurance signatures or chain links failed verification");
            summary = { records: journal.records, checkpoint: checkpointFor(journal.entries.at(-1)), reporterAddress };
          }
          verified = { raw, summary };
        }
        return { ...verified.summary, error: recordingError };
      } catch (error) {
        return { ...empty, error: error.message };
      }
    },
    reset() {
      storage.setItem(ASSURANCE_KEY, "null");
      recordingError = "";
    },
  };
}
