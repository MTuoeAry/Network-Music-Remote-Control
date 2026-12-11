/** Roving focus for the site's existing automatic-activation tab groups. */
export function keyboardTabs(buttons: NodeListOf<HTMLButtonElement>) {
  buttons.forEach((button, index) => {
    button.addEventListener('keydown', (event) => {
      let next = index;
      if (event.key === 'ArrowRight') next = (index + 1) % buttons.length;
      else if (event.key === 'ArrowLeft') next = (index - 1 + buttons.length) % buttons.length;
      else if (event.key === 'Home') next = 0;
      else if (event.key === 'End') next = buttons.length - 1;
      else return;
      event.preventDefault();
      buttons[next].focus();
      buttons[next].click();
    });
  });
}
