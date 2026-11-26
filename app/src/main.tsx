import { render } from "solid-js/web";
import "@fontsource-variable/geist";
import "@fontsource-variable/geist-mono";
import "@mare-web/node-renderer/node-renderer.css";
import "./styles/theme.css";
import { App } from "./App";

render(() => <App />, document.getElementById("root")!);
