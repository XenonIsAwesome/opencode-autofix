// One of two real processes claiming the same events over one state directory, as two opencode processes would (the step Controller.claimEvents takes).
// usage: bun claim-process.ts <stateDir> <count>   -> prints the ids this process claimed
import { JsonStore } from "../../src/state";
import { makePersist } from "../../src/wiring";

const [dir, count] = process.argv.slice(2);
const persist = makePersist(new JsonStore(dir!));
const claimed: string[] = [];
for (let i = 0; i < Number(count); i++) {
  const id = `e${i}`;
  persist.updateMr!("h/g/p!1", (st) => { if (!st.handled.includes(id)) { st.handled.push(id); claimed.push(id); } });
}
process.stdout.write(JSON.stringify(claimed));
