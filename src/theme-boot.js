// Runs before the page paints (classic script in <head>), so there is no
// flash of the wrong theme. Choice: cabal.v2.theme = "system" | "light" | "dark".
(function () {
  var pref = "system";
  try { pref = localStorage.getItem("cabal.v2.theme") || "system"; } catch (e) { /* blocked storage */ }
  var light = window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches;
  var theme = pref === "light" || pref === "dark" ? pref : (light ? "light" : "dark");
  document.documentElement.setAttribute("data-theme", theme);
})();
