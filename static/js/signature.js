/* The maker's signature in the browser console (DevTools): name, sloth, a line, where to find him.
   Console only: nothing on the page, nothing stored, nothing sent. Kept as one-line strings because the
   app.js minifier strips leading spaces from every line. */
(() => {
  'use strict';
  // `portfolio` is shown when set; the GitHub page stands in if it is ever emptied.
  const AUTHOR = {
    name: 'Saikat',
    portfolio: 'https://saikatroy.netlify.app/',
    github: 'https://github.com/saikatnjm',
    coffee: 'https://buymeacoffee.com/njmsaikat',
  };
  // "Saikat" in figlet's Small font
  const NAME_ART = [
    '  ___       _ _        _   ',
    ' / __| __ _(_) |____ _| |_ ',
    ' \\__ \\/ _` | | / / _` |  _|',
    ' |___/\\__,_|_|_\\_\\__,_|\\__|',
  ].join('\n');
  const SLOTH = [
    ' _____________________________',
    '      \\\\  //                  ',
    '       \\\\//    .-"""-.         ',
    '        ||    / -   - \\    z  ',
    '        ||   | (o) (o) |  z   ',
    '        ||    \\   ^   /  z    ',
    "        ||   / '-...-' \\      ",
    '        ||__/ /|     |\\ \\__   ',
    '        \\____/ |_____| \\____/ ',
  ].join('\n');
  try {
    if (window.__sig) return;
    window.__sig = 1;
    const lines = [
      [NAME_ART, 'color:#e5484d;font-weight:bold;font-family:monospace'],
      [`Chobi — made by ${AUTHOR.name}`, 'font-weight:bold'],
      [SLOTH, 'color:#92400e;font-family:monospace'],
      ["I'm a sloth: I've been buffering since 2009, and I still finished the movie. 🦥🍿", 'color:#888;font-style:italic'],
      [`🌐 ${AUTHOR.portfolio ? 'Portfolio' : 'GitHub'}: ${AUTHOR.portfolio || AUTHOR.github}`, 'color:#2563eb'],
      [`☕ Buy me a coffee: ${AUTHOR.coffee}`, 'color:#b45309;font-weight:bold'],
    ];
    for (const [text, css] of lines) console.log('%c' + text, css);
  } catch (e) { /* a console greeting must never break the app */ }
})();
