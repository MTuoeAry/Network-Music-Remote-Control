// 从首页或旧书签直接进入对应的答案。
function revealAnswer(hash: string) {
  const question = document.getElementById(hash.slice(1));
  if (question instanceof HTMLDetailsElement) {
    question.open = true;
    question.scrollIntoView({ block: 'start', behavior: 'instant' });
  }
}
revealAnswer(location.hash);
window.addEventListener('hashchange', () => revealAnswer(location.hash));
