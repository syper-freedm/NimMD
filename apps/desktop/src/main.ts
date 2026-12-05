import { showLaunch } from "./launch";
import { mountUpdateBanner } from "./update-banner";
import "./style.css";

const root = document.getElementById("app");
if (root) {
  void showLaunch(root);
  void mountUpdateBanner(root);
}
