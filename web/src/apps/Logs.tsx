import JournalView from "../ui/journal";
import type { WinState } from "../wm/store";
import { Toolbar } from "../ui/frame";

export default function Logs(props: { win: WinState }) {
  return (
    <div class="logs">
      <Toolbar app="logs" />
      <JournalView lines={500} win={props.win} />
    </div>
  );
}
