(function () {
  document.querySelectorAll('img[onerror="this.remove()"]').forEach(function (image) {
    image.addEventListener('error', function () {
      image.remove();
    }, { once: true });
    image.removeAttribute('onerror');
  });

  var destinations = {
    'home': 'index.html#home',
    'about us': 'about-us.html#top',
    'amenities': 'amenities.html#top',
    'gallery': 'gallery.html#top',
    'testimonials': 'testimonials.html#top',
    'pricing': 'pricing.html#top',
    'contact us': 'contact-us.html#contact',
    'blog': 'blog.html'
  };
  var currentPage = window.location.pathname.split('/').pop().toLowerCase() || 'index.html';
  var links = document.querySelectorAll('nav:not(.crumbs) a');

  function markCurrentPage() {
    links.forEach(function (link) {
      var label = link.textContent.trim().toLowerCase();
      var destination = destinations[label];
      if (!destination) return;

      var isCurrentPage = destination.split('#')[0] === currentPage ||
        (destination === 'blog.html' && currentPage.indexOf('blog') === 0);
      link.classList.toggle('on', isCurrentPage);
      if (isCurrentPage) {
        link.setAttribute('aria-current', 'page');
      } else {
        link.removeAttribute('aria-current');
      }
    });
  }

  links.forEach(function (link) {
    var label = link.textContent.trim().toLowerCase();
    var destination = destinations[label];
    if (!destination) return;

    link.href = destination;
  });
  markCurrentPage();
  window.addEventListener('scroll', markCurrentPage, { passive: true });
})();
