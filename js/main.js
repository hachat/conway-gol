import { createBoard } from './board.js';
import { createLab } from './lab.js';

const tabs = [...document.querySelectorAll('[role=tab]')];

function select(name) {
  for (const tab of tabs) {
    const on = tab.id === `tab-${name}`;
    tab.setAttribute('aria-selected', on);
    tab.tabIndex = on ? 0 : -1;
    document.getElementById(tab.getAttribute('aria-controls')).hidden = !on;
  }
  if (name === 'board') board.render();
  else {
    board.pause();
    lab.show();
  }
}

const board = createBoard();
const lab = createLab({
  threshold: board.threshold,
  openRun(run) {
    board.openRun(run);
    select('board');
    scrollTo(0, 0);
  },
});

tabs.forEach((tab, i) => {
  tab.onclick = () => select(tab.id.slice(4));
  tab.onkeydown = (event) => {
    if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
    const next = tabs[(i + 1) % tabs.length];
    next.focus();
    next.click();
  };
});
