// DinnerCart's own "are you sure?" box, in place of the browser's confirm().
// ask() resolves true if the action was tapped, and false on Cancel, ×, Escape,
// a tap outside the box, or the phone's Back button.
import { escapeHtml as h } from './util.js';

let closeOpen = null; // settles the box that's open, if any

// title: the question. name: what it's about, if one thing. text: what happens.
// action: the button's label; kind: 'drop' (red) removes, 'go' (green) moves forward.
export function ask({ title, name = '', text = '', action, kind = 'drop' }) {
  closeOpen?.(false);
  return new Promise((resolve) => {
    const box = document.createElement('dialog');
    box.className = 'ask';
    box.setAttribute('aria-labelledby', 'ask-title');
    if (name || text) box.setAttribute('aria-describedby', 'ask-body');
    box.innerHTML = `
      <div class="ask-box">
        <div class="ask-head">
          <h2 id="ask-title">${h(title)}</h2>
          <button type="button" class="ask-close" data-answer="no" aria-label="Close">×</button>
        </div>
        ${name || text ? `<div class="ask-body" id="ask-body">${name ? `<strong>${h(name)}</strong>` : ''}${text ? `<p>${h(text)}</p>` : ''}</div>` : ''}
        <div class="ask-foot">
          <button type="button" data-answer="no" autofocus>Cancel</button>
          <button type="button" class="${kind} on" data-answer="yes">${h(action)}</button>
        </div>
      </div>`;

    const settle = (answer) => {
      closeOpen = null;
      window.removeEventListener('popstate', leave);
      box.close();
      box.remove();
      resolve(answer);
    };
    const leave = () => settle(false);
    closeOpen = settle;

    box.addEventListener('click', (e) => {
      e.stopPropagation(); // the page's own handlers aren't for these buttons
      const answer = e.target.closest('[data-answer]')?.dataset.answer;
      if (answer) settle(answer === 'yes');
      else if (e.target === box) settle(false); // the dimmed page around it
    });
    box.addEventListener('cancel', (e) => { e.preventDefault(); settle(false); });
    // Escape here closes the box only, not the Cook screen under it.
    box.addEventListener('keydown', (e) => e.stopPropagation());
    window.addEventListener('popstate', leave);

    document.body.append(box);
    box.showModal();
  });
}
