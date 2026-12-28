import { ViteSSG } from "vite-ssg";
import App from "./App.vue";
import "./styles/site.css";
import routes from "./generated/routes";

export const createApp = ViteSSG(App, { routes });
