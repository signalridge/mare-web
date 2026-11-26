import { render } from "solid-js/web";
import { createSignal, onMount } from "solid-js";
import { Rpc } from "./rpc";

function App() {
  const [status, setStatus] = createSignal("connecting…");
  onMount(async () => {
    const rpc = new Rpc();
    try {
      await rpc.ready;
      setStatus("connected");
    } catch {
      setStatus("not connected: open the link from `mare web url` first");
    }
  });
  return (
    <main>
      <h1>mare</h1>
      <p>{status()}</p>
    </main>
  );
}

render(() => <App />, document.getElementById("root")!);
