/**
 * OUIDROP Mailer - Sections repliables de la colonne de gauche (onglet Préparation).
 * L'état est mémorisé par section dans le navigateur (facultatif).
 */
(function () {
  'use strict';

  var App = window.App;
  var KEY = 'ouidrop_collapsed';

  function read() { try { return JSON.parse(localStorage.getItem(KEY)) || {}; } catch (e) { return {}; } }
  function write(v) { try { localStorage.setItem(KEY, JSON.stringify(v)); } catch (e) { /* indisponible */ } }

  function init() {
    var col = document.querySelector('#mail-workspace > .col');
    if (!col) return;
    var saved = read();
    var cards = Array.prototype.slice.call(col.children).filter(function (c) { return c.classList.contains('card'); });

    function apply(card, collapsed) {
      card.classList.toggle('collapsed', collapsed);
      var btn = card.querySelector('.collapse-btn');
      btn.setAttribute('aria-expanded', String(!collapsed));
      btn.title = collapsed ? 'Déplier' : 'Replier';
    }

    cards.forEach(function (card, i) {
      var title = card.querySelector('h2');
      if (!title) return;
      var key = card.id || 'card-' + i;
      var head = title.parentElement.classList.contains('card-head') ? title.parentElement : null;
      if (!head) { // titre seul : on l'enveloppe pour y placer le bouton
        head = document.createElement('div');
        head.className = 'card-head';
        title.replaceWith(head);
        head.appendChild(title);
      }
      head.classList.add('collapsible-head');
      var btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'btn btn-icon btn-sm collapse-btn';
      btn.setAttribute('aria-label', 'Replier ou déplier la section ' + title.textContent.trim());
      btn.innerHTML = '<svg class="ic"><use href="#i-chevron"/></svg>';
      btn.addEventListener('click', function () {
        var now = !card.classList.contains('collapsed');
        apply(card, now);
        var s = read(); if (now) s[key] = 1; else delete s[key]; write(s);
      });
      head.appendChild(btn);
      apply(card, !!saved[key]);
    });
  }

  App.on('ready', init);
})();
