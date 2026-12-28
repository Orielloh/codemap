// Interactive copy buttons, agent setup tabs, and docs scroll spy
function attachCopyHandlers() {
  for (const btn of document.querySelectorAll("[data-copy], [data-copy-text]")) {
    btn.addEventListener("click", () => {
      const targetId = btn.getAttribute("data-copy");
      const rawText =
        btn.getAttribute("data-copy-text") ??
        (targetId ? document.getElementById(targetId)?.textContent?.trim() : "");
      if (!rawText) return;
      void navigator.clipboard?.writeText(rawText).then(() => {
        const prev = btn.textContent;
        btn.textContent = "Copied";
        btn.classList.add("copied");
        window.setTimeout(() => {
          btn.textContent = prev;
          btn.classList.remove("copied");
        }, 1800);
      });
    });
  }
}

function attachTabs() {
  for (const shell of document.querySelectorAll("[data-tabs]")) {
    const buttons = [...shell.querySelectorAll(".tab-btn")];
    const panels = [...shell.querySelectorAll(".tab-panel")];
    for (const btn of buttons) {
      btn.addEventListener("click", () => {
        const target = btn.getAttribute("data-tab");
        for (const b of buttons) {
          b.setAttribute("aria-selected", String(b === btn));
        }
        for (const p of panels) {
          p.hidden = p.getAttribute("data-panel") !== target;
        }
      });
    }
  }
}

function attachDocsScrollSpy() {
  const navLinks = [...document.querySelectorAll(".docs-sidebar a[href^='#']")];
  if (!navLinks.length) return;
  const sections = navLinks
    .map((a) => document.querySelector(a.getAttribute("href")))
    .filter(Boolean);

  function updateActive() {
    const scrollY = window.scrollY + 110;
    let activeId = sections[0]?.id;
    for (const sec of sections) {
      if (sec.offsetTop <= scrollY) activeId = sec.id;
    }
    for (const a of navLinks) {
      a.classList.toggle("active", a.getAttribute("href") === `#${activeId}`);
    }
  }

  window.addEventListener("scroll", updateActive, { passive: true });
  updateActive();
}

attachCopyHandlers();
attachTabs();
attachDocsScrollSpy();
