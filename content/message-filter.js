(() => {
  const app = globalThis.BiliDanmaku ??= {};

  function isStandalonePunctuation(value) {
    const text = String(value ?? '')
      .normalize('NFKC')
      .replace(/[\p{White_Space}\p{Cf}\p{Cc}]/gu, '')
      .trim();
    if (!text) return false;

    return Array.from(text).every((character) => {
      if (/\p{Extended_Pictographic}|\p{Emoji_Presentation}/u.test(character)) return false;
      return /^[\p{P}\p{Sm}\p{Sk}\p{Sc}\p{So}]$/u.test(character)
        && !/^[_#*©®™]$/u.test(character);
    });
  }

  function isFilteredMessage(message, filters) {
    if (filters.emoji) {
      const text = message.textContent.trim();
      if (message.messageType === 'emoji' || (message.messageType === 'mixed' && !text)) return true;
      if (text && /^(?:[\p{Extended_Pictographic}\p{Emoji_Presentation}\uFE0F\uFE0E\u200D\s]|[0-9#*]\uFE0F?\u20E3)+$/u.test(text)) return true;
    }
    if (!filters.punctuation) return false;

    return isStandalonePunctuation(message.textContent ?? message.content ?? '');
  }

  app.isFilteredMessage = isFilteredMessage;
  app.latestVisibleMessages = (messages, filters, limit) => {
    const latest = [];
    for (let i = messages.length - 1; i >= 0 && latest.length < limit; i--) {
      if (!isFilteredMessage(messages[i], filters)) latest.push(messages[i]);
    }
    return latest.reverse();
  };
})();
