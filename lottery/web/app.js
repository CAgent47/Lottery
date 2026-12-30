(function () {
  "use strict";

  var $ = function (s) { return document.querySelector(s); };
  var state = { 
    cfg: null, 
    name: "", 
    invoice: 0, 
    busy: false, 
    view: "login", 
    adminToken: null, 
    adminPage: 1, 
    adminSearch: "",
    wheelItems: []
  };
  var reduceMotion = window.matchMedia &&
    window.matchMedia("(prefers-reduced-motion: reduce)").matches;

  /* =====================  bridge to Python  ===================== */
  var viaHash = location.protocol === "file:";
  var rpcId = 0, pending = null, chain = Promise.resolve();

  function b64url(text) {
    var utf8 = unescape(encodeURIComponent(text));
    return btoa(utf8).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  }

  window.__rpcReply = function (id, payload) {
    if (pending && pending.id === id) {
      var p = pending; pending = null;
      clearTimeout(p.timer);
      try { p.resolve(JSON.parse(payload)); }
      catch (e) { p.resolve({ ok: false, error: "پاسخ نامعتبر." }); }
    }
  };

  function rawCall(method, params) {
    return new Promise(function (resolve) {
      if (!viaHash) {
        fetch("/api", {
          method: "POST", headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ m: method, p: params || {} })
        }).then(function (r) { return r.json(); }).then(resolve)
          .catch(function () { resolve({ ok: false, error: "خطای اتصال." }); });
        return;
      }
      var id = ++rpcId;
      var timer = setTimeout(function () {
        if (pending && pending.id === id) {
          pending = null;
          resolve({ ok: false, error: "پاسخی از برنامه دریافت نشد. لطفاً دوباره تلاش کنید." });
        }
      }, 8000);
      pending = { id: id, resolve: resolve, timer: timer };
      location.hash = "rpc/" + id + "/" + b64url(JSON.stringify({ m: method, p: params || {} }));
    });
  }

  function call(method, params) {
    chain = chain.then(function () { return rawCall(method, params); });
    return chain;
  }

  /* =====================  views  ===================== */
  var clearSparks = function () {};            // sparks removed: too heavy for the tablet
  var loginType = { start: function () {}, stop: function () {} };   // set by the typewriter below
  function show(name) {
    state.view = name;
    clearSparks();
    if (name === "login") loginType.start(); else loginType.stop();
    document.querySelectorAll(".view").forEach(function (v) {
      v.hidden = v.dataset.view !== name;
    });
    $("#app").scrollTop = 0;
    if (name !== "result") confetti.stop();
    if (name === "wheel") requestAnimationFrame(function () {
      fitWheel();
      playWheelIntro();
    });
  }

  /* =====================  helpers  ===================== */
  function toAsciiDigits(s) {
    return s.replace(/[\u06F0-\u06F9]/g, function (c) { return c.charCodeAt(0) - 0x06F0; })
            .replace(/[\u0660-\u0669]/g, function (c) { return c.charCodeAt(0) - 0x0660; });
  }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function fa(n) { return Number(n).toLocaleString("fa-IR"); }
  function icon(id) {
    return '<svg class="icon sm"><use href="#' + id + '"/></svg>';
  }
  function toast(msg) {
    var t = document.createElement("div");
    t.className = "toast";
    t.textContent = msg;
    document.body.appendChild(t);
    requestAnimationFrame(function () { t.classList.add("show"); });
    setTimeout(function () {
      t.classList.remove("show");
      setTimeout(function () { t.remove(); }, 300);
    }, 2500);
  }
  function handleAuthFailure(r) {
    if (!r.ok && r.error && r.error.indexOf("غیرمجاز") !== -1) {
      state.adminToken = null;
      show("login");
      return true;
    }
    return false;
  }

  /* =====================  login  ===================== */
  var form = $("#form"), errorEl = $("#error"), submitBtn = $("#submit");

  function populateSectionOptions(select, current, allowEmpty) {
    if (!select) return;
    var sections = (state.cfg && state.cfg.purchaseSections) || [];
    select.innerHTML = "";

    var placeholder = document.createElement("option");
    placeholder.value = "";
    placeholder.textContent = allowEmpty ? "بدون بخش" : "بخش خرید را انتخاب کنید…";
    if (!allowEmpty) placeholder.disabled = true;
    select.appendChild(placeholder);

    sections.forEach(function (section) {
      var opt = document.createElement("option");
      opt.value = section;
      opt.textContent = section;
      select.appendChild(opt);
    });

    var wanted = (current && sections.indexOf(current) !== -1) ? current : "";
    select.value = wanted;
    // form.reset() restores each <option>'s default state. Mark the chosen one
    // (the placeholder unless editing) as default, otherwise reset() would jump
    // to the first real section ("مبلمان").
    for (var i = 0; i < select.options.length; i++) {
      select.options[i].defaultSelected = (select.options[i].value === wanted);
    }
  }

  $("#phone").addEventListener("input", function (e) {
    e.target.value = toAsciiDigits(e.target.value).replace(/[^\d+]/g, "");
  });
  $("#invoice").addEventListener("input", function (e) {
    e.target.value = toAsciiDigits(e.target.value).replace(/\D/g, "");
  });

  form.addEventListener("focusin", function (e) {
    if (e.target.tagName !== "INPUT") return;
    setTimeout(function () {
      e.target.scrollIntoView({ block: "center", behavior: "auto" });
    }, 320);
  });

  function setError(msg) { errorEl.textContent = msg || ""; }
  function clearForm() {
    form.reset();
    populateSectionOptions($("#purchaseSection"), "", false);
    setError("");
  }

  form.addEventListener("submit", function (e) {
    e.preventDefault();
    if (submitBtn.disabled) return;
    setError("");

    var section = $("#purchaseSection").value;
    if (!section) {
      setError("لطفاً بخش خرید را انتخاب کنید.");
      return;
    }

    if (document.activeElement && document.activeElement.blur) document.activeElement.blur();
    submitBtn.disabled = true;

    call("register", {
      first: $("#first").value, last: $("#last").value,
      phone: $("#phone").value, invoice: $("#invoice").value,
      purchase_section: section
    }).then(function (r) {
      if (!r.ok) { setError(r.error); return null; }
      state.name = r.name; state.invoice = r.invoice;
      return ensureConfig(true).then(function (ok) {
        if (!ok) { setError("چرخ بارگذاری نشد. لطفاً دوباره تلاش کنید."); return; }
        prepareWheel();
        show("wheel");
      });
    }).then(function () { submitBtn.disabled = false; },
            function () { submitBtn.disabled = false; setError("مشکلی پیش آمد."); });
  });

  function ensureConfig(force) {
    if (state.cfg && !force) return Promise.resolve(true);
    return call("config").then(function (r) {
      if (!r.ok) return false;
      state.cfg = r; return true;
    });
  }

  function logout() {
    state.busy = false;
    stopSpin();
    clearForm();
    var revealEl = $("#prizeReveal");
    if (revealEl) revealEl.classList.remove("active");
    show("login");
  }

  /* =====================  3-dot Menu ===================== */
  var menuBtn = $("#menuBtn");
  var dropdownMenu = $("#dropdownMenu");
  var openAdminBtn = $("#openAdminBtn");

  if (menuBtn) {
    menuBtn.addEventListener("click", function (e) {
      e.stopPropagation();
      dropdownMenu.hidden = !dropdownMenu.hidden;
    });
    document.addEventListener("click", function () {
      if (!dropdownMenu.hidden) dropdownMenu.hidden = true;
    });
  }

  openAdminBtn.addEventListener("click", function () {
    dropdownMenu.hidden = true;
    checkAdminStatus();
  });

  function checkAdminStatus() {
    call("admin_status").then(function (r) {
      if (r.ok) {
        buildRestoreLink();
        if (!r.initialized) {
          $("#adminSetupSection").hidden = false;
          $("#adminAuthBtn").textContent = "راه‌اندازی و ورود";
        } else {
          $("#adminSetupSection").hidden = true;
          $("#adminAuthBtn").textContent = "ورود";
        }
        bk.initialized = !!r.initialized;
        if (bk.restoreLink) {
          bk.restoreLink.hidden = false;
          bk.restoreLink.textContent = r.initialized
            ? "بازیابی از فایل بکاپ (با نام کاربری و رمز ادمین فعلی)"
            : "بازیابی از فایل بکاپ (بعد از نصب مجدد)";
        }
        show("admin-login");
        $("#adminUser").value = "";
        $("#adminPass").value = "";
        $("#adminAuthError").textContent = "";
      }
    });
  }

  /* =====================  Admin Auth  ===================== */
  var adminAuthForm = $("#adminAuthForm");
  adminAuthForm.addEventListener("submit", function (e) {
    e.preventDefault();
    var user = $("#adminUser").value;
    var pass = $("#adminPass").value;
    var btn = $("#adminAuthBtn");
    var errEl = $("#adminAuthError");
    
    btn.disabled = true;
    errEl.textContent = "";

    var method = $("#adminSetupSection").hidden ? "admin_login" : "admin_setup";
    
    call(method, { username: user, password: pass }).then(function (r) {
      btn.disabled = false;
      if (!r.ok) {
        errEl.textContent = r.error;
        return;
      }
      
      if (method === "admin_setup") {
        call("admin_login", { username: user, password: pass }).then(function (loginRes) {
          if (loginRes.ok) {
            state.adminToken = loginRes.token;
            loadAdminDashboard();
          }
        });
      } else {
        state.adminToken = r.token;
        loadAdminDashboard();
      }
    });
  });

  $("#backToLogin").addEventListener("click", function () {
    show("login");
  });

  /* =====================  Admin Dashboard  ===================== */
  var PER_PAGE = 10;

  function loadAdminDashboard() {
    state.adminPage = 1;
    state.adminSearch = "";
    $("#adminSearch").value = "";
    show("admin-dashboard");
    fetchDashboardData();
    fetchWheelItems();
  }

  function renderPrizes(prizes) {
    var list = $("#prizeList");
    list.innerHTML = "";
    if (!prizes.length) {
      list.appendChild(el("li", "prize-empty", "هنوز جایزه‌ای برده نشده است."));
      return;
    }
    var max = prizes[0].count || 1;
    prizes.forEach(function (p) {
      var color = (state.cfg && state.cfg.prizeColors[p.prize]) || "#888888";
      var li = el("li", "prize-row");
      var dot = el("span", "prize-dot");
      dot.style.background = color;
      var bar = el("span", "prize-bar");
      var fill = document.createElement("i");
      fill.style.width = Math.max(6, Math.round(p.count / max * 100)) + "%";
      fill.style.background = color;
      bar.appendChild(fill);
      li.appendChild(dot);
      li.appendChild(el("span", "prize-name", p.prize));
      li.appendChild(el("span", "prize-count", fa(p.count)));
      li.appendChild(bar);
      list.appendChild(li);
    });
  }

  function renderUsers(users, page) {
    var tbody = $("#adminTableBody");
    tbody.innerHTML = "";
    if (!users.length) {
      var empty = el("tr");
      var c = el("td", "empty-cell", "موردی یافت نشد.");
      c.colSpan = 8;
      empty.appendChild(c);
      tbody.appendChild(empty);
      return;
    }
    users.forEach(function (u, i) {
      var played = u.lottery_check === 1;
      var won = played && u.prize !== state.cfg.pooch;
      var row = el("tr");

      row.appendChild(el("td", "", fa((page - 1) * PER_PAGE + i + 1)));
      row.appendChild(el("td", "", ((u.first_name || "") + " " + (u.last_name || "")).trim() || "-"));

      var ph = el("td", "", u.phone || "-"); ph.dir = "ltr"; row.appendChild(ph);
      row.appendChild(el("td", "", String(u.factorID)));
      row.appendChild(el("td", "", u.purchase_section || "-"));
      row.appendChild(el("td", "", won ? u.prize : "-"));

      var st = el("td");
      st.appendChild(el("span",
        "status-pill " + (played ? (won ? "status-win" : "status-used") : "status-pending"),
        played ? (won ? "برنده" : "پوچ") : "در انتظار"));
      row.appendChild(st);

      var act = el("td", "actions-cell");

      var editBtn = el("button", "icon-btn sm");
      editBtn.type = "button";
      editBtn.setAttribute("aria-label", "ویرایش");
      editBtn.innerHTML = icon("i-edit");
      editBtn.onclick = function () { openUserDialog(u); };

      var delBtn = el("button", "icon-btn sm danger");
      delBtn.type = "button";
      delBtn.setAttribute("aria-label", "حذف");
      delBtn.innerHTML = icon("i-trash");
      delBtn.onclick = function () { openUserDeleteDialog(u); };

      act.appendChild(editBtn);
      act.appendChild(delBtn);
      row.appendChild(act);

      tbody.appendChild(row);
    });
  }

  function renderPager(r) {
    var totalPages = Math.max(1, Math.ceil(r.total / PER_PAGE));
    $("#pageInfo").textContent =
      "صفحهٔ " + fa(r.page) + " از " + fa(totalPages) + " — " + fa(r.total) + " مورد";

    var box = $("#pageButtons");
    box.innerHTML = "";
    var prev = el("button", "page-btn");
    prev.type = "button"; prev.setAttribute("aria-label", "قبلی");
    prev.innerHTML = icon("i-chev-r");
    prev.disabled = r.page <= 1;
    prev.onclick = function () { state.adminPage = r.page - 1; fetchDashboardData(); };
    var next = el("button", "page-btn");
    next.type = "button"; next.setAttribute("aria-label", "بعدی");
    next.innerHTML = icon("i-chev-l");
    next.disabled = r.page >= totalPages;
    next.onclick = function () { state.adminPage = r.page + 1; fetchDashboardData(); };
    box.appendChild(prev);
    box.appendChild(next);
  }

  function fetchDashboardData() {
    if (!state.adminToken) return;
    ensureConfig(false).then(function () {
      return call("admin_dashboard", {
        token: state.adminToken, page: state.adminPage, search: state.adminSearch
      });
    }).then(function (r) {
      if (!r.ok) {
        handleAuthFailure(r);
        return;
      }
      state.adminPage = r.page;
      $("#statWins").textContent = fa(r.stats.total_wins);
      $("#statPlayed").textContent = fa(r.stats.total_played);
      $("#statPending").textContent = fa(r.stats.total_pending);
      $("#statRate").textContent = fa(r.stats.success_rate) + "٪";
      renderPrizes(r.prizes);
      renderSections(r.sections || []);
      buildBackupCard();
      renderUsers(r.users, r.page);
      renderPager(r);
    });
  }

  var searchTimeout;
  $("#adminSearch").addEventListener("input", function (e) {
    clearTimeout(searchTimeout);
    searchTimeout = setTimeout(function () {
      state.adminSearch = e.target.value;
      state.adminPage = 1;
      fetchDashboardData();
    }, 500);
  });

  $("#adminLogoutBtn").addEventListener("click", function () {
    call("admin_logout", { token: state.adminToken }).then(function () {
      state.adminToken = null;
      show("login");
    });
  });

  /* =====================  Admin — User CRUD  ===================== */
  var editingUser = null;

  function uniquePrizeNames() {
    var seen = {};
    var result = [];
    (state.cfg.gifts || []).forEach(function (g) {
      if (!seen[g]) { seen[g] = true; result.push(g); }
    });
    return result;
  }

  function populatePrizeOptions(currentPrize) {
    var sel = $("#uf-prize");
    sel.innerHTML = "";
    var seen = {};
    var names = uniquePrizeNames();
    if (currentPrize && names.indexOf(currentPrize) === -1) {
      names.unshift(currentPrize);
    }
    names.forEach(function (p) {
      if (seen[p]) return;
      seen[p] = true;
      var opt = document.createElement("option");
      opt.value = p;
      opt.textContent = p;
      sel.appendChild(opt);
    });
  }

  function updatePrizeVisibility() {
    var played = $("#uf-played").value === "1";
    $("#uf-prize-field").style.display = played ? "" : "none";
  }

  function openUserDialog(user) {
    ensureConfig(false).then(function (ok) {
      if (!ok) { toast("خطا در بارگذاری تنظیمات."); return; }

      editingUser = user || null;
      var isEdit = !!editingUser;
      $("#userDialogTitle").textContent = isEdit ? "ویرایش کاربر" : "افزودن کاربر";

      $("#uf-invoice").value = isEdit ? String(editingUser.factorID) : "";
      $("#uf-invoice").readOnly = isEdit;

      $("#uf-first").value = isEdit ? (editingUser.first_name || "") : "";
      $("#uf-last").value = isEdit ? (editingUser.last_name || "") : "";
      $("#uf-phone").value = isEdit ? (editingUser.phone || "") : "";

      populateSectionOptions(
        $("#uf-section"),
        isEdit ? (editingUser.purchase_section || "") : "",
        true
      );

      $("#uf-played").value = isEdit ? String(editingUser.lottery_check) : "0";

      populatePrizeOptions(isEdit ? editingUser.prize : null);
      $("#uf-prize").value = isEdit ? (editingUser.prize || state.cfg.pooch) : state.cfg.pooch;

      updatePrizeVisibility();
      $("#uf-error").textContent = "";
      $("#userDialogSubmit").disabled = false;

      $("#userDialog").showModal();
      setTimeout(function () {
        (isEdit ? $("#uf-first") : $("#uf-invoice")).focus();
      }, 50);
    });
  }

  function openUserDeleteDialog(user) {
    var name = ((user.first_name || "") + " " + (user.last_name || "")).trim() || "-";
    askConfirm(
      "حذف کاربر",
      'آیا از حذف «' + name + '» (فاکتور ' + user.factorID + ') مطمئن هستید؟',
      function () {
        return call("admin_delete_user", {
          token: state.adminToken,
          invoice: user.factorID
        }).then(function (r) {
          if (r.ok) { toast("کاربر حذف شد."); fetchDashboardData(); }
          return r;
        });
      }
    );
  }

  $("#addUserBtn").addEventListener("click", function () {
    openUserDialog(null);
  });

  $("#userDialogClose").addEventListener("click", function () {
    $("#userDialog").close();
  });
  $("#userDialogCancel").addEventListener("click", function () {
    $("#userDialog").close();
  });

  $("#uf-played").addEventListener("change", updatePrizeVisibility);

  $("#uf-phone").addEventListener("input", function (e) {
    e.target.value = toAsciiDigits(e.target.value).replace(/[^\d+]/g, "");
  });
  $("#uf-invoice").addEventListener("input", function (e) {
    e.target.value = toAsciiDigits(e.target.value).replace(/\D/g, "");
  });

  $("#userForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = $("#userDialogSubmit");
    if (btn.disabled) return;
    btn.disabled = true;
    $("#uf-error").textContent = "";

    var played = parseInt($("#uf-played").value, 10);
    var payload = {
      token: state.adminToken,
      invoice: $("#uf-invoice").value,
      first: $("#uf-first").value,
      last: $("#uf-last").value,
      phone: $("#uf-phone").value,
      purchase_section: $("#uf-section").value,
      played: played,
      prize: played === 1 ? $("#uf-prize").value : state.cfg.pooch
    };

    var method = editingUser ? "admin_update_user" : "admin_create_user";

    call(method, payload).then(function (r) {
      btn.disabled = false;
      if (!r.ok) {
        if (!handleAuthFailure(r)) {
          $("#uf-error").textContent = r.error;
        }
        return;
      }
      $("#userDialog").close();
      toast(editingUser ? "کاربر ویرایش شد." : "کاربر اضافه شد.");
      fetchDashboardData();
    }, function () {
      btn.disabled = false;
      $("#uf-error").textContent = "مشکلی پیش آمد. دوباره تلاش کنید.";
    });
  });

  /* =====================  Admin — Wheel Items  ===================== */
  var editingWheelItem = null;

  function fetchWheelItems() {
    if (!state.adminToken) return;
    call("admin_list_wheel", { token: state.adminToken }).then(function (r) {
      if (!r.ok) {
        handleAuthFailure(r);
        return;
      }
      state.wheelItems = r.items;
      renderWheelItems();
      setLayoutFromServer(r);
    });
  }

  function renderWheelItems() {
    var list = $("#wheelItemList");
    list.innerHTML = "";
    if (!state.wheelItems.length) {
      list.appendChild(el("li", "wheel-empty", "هیچ جایزه‌ای تعریف نشده است."));
      return;
    }
    state.wheelItems.forEach(function (item) {
      var li = el("li", "wheel-item-row");

      // Color swatches — pooch has two alternating colours.
      var swatchWrap = el("span", "wheel-item-swatches");
      if (item.is_pooch && item.color2) {
        var s1 = el("span", "wheel-item-color");
        s1.style.background = item.color;
        var s2 = el("span", "wheel-item-color");
        s2.style.background = item.color2;
        swatchWrap.appendChild(s1);
        swatchWrap.appendChild(s2);
      } else {
        var s = el("span", "wheel-item-color");
        s.style.background = item.color || "#888888";
        swatchWrap.appendChild(s);
      }
      li.appendChild(swatchWrap);

      var nameWrap = el("span", "wheel-item-name", item.name);
      if (item.is_pooch) {
        nameWrap.appendChild(el("span", "wheel-item-badge", "رزرو"));
      }
      li.appendChild(nameWrap);

      li.appendChild(el("span", "wheel-item-count", "× " + fa(item.count)));

      var editBtn = el("button", "icon-btn sm");
      editBtn.type = "button";
      editBtn.setAttribute("aria-label", "ویرایش");
      editBtn.innerHTML = icon("i-edit");
      editBtn.onclick = function () { openWheelItemDialog(item); };
      li.appendChild(editBtn);

      if (item.is_pooch) {
        // Pooch cannot be deleted — placeholder keeps row alignment.
        var locked = el("span", "icon-btn sm locked");
        locked.setAttribute("aria-hidden", "true");
        locked.title = "این جایزه رزرو است و حذف نمی‌شود";
        locked.innerHTML = icon("i-trash");
        li.appendChild(locked);
      } else {
        var delBtn = el("button", "icon-btn sm danger");
        delBtn.type = "button";
        delBtn.setAttribute("aria-label", "حذف");
        delBtn.innerHTML = icon("i-trash");
        delBtn.onclick = function () { openWheelDeleteDialog(item); };
        li.appendChild(delBtn);
      }

      list.appendChild(li);
    });
  }

  function openWheelItemDialog(item) {
    editingWheelItem = item || null;
    var isEdit = !!editingWheelItem;
    var isPooch = isEdit && !!editingWheelItem.is_pooch;

    $("#wheelItemDialogTitle").textContent = isEdit ? "ویرایش جایزه" : "افزودن جایزه";

    $("#wf-name").value = isEdit ? editingWheelItem.name : "";
    $("#wf-name").readOnly = isPooch;  // pooch name is reserved

    $("#wf-count").value = isEdit ? String(editingWheelItem.count) : "1";

    $("#wf-color").value = isEdit && editingWheelItem.color
      ? editingWheelItem.color : "#E8B85A";
    $("#wf-color2").value = isEdit && editingWheelItem.color2
      ? editingWheelItem.color2 : "#262B40";

    $("#wf-color2-field").hidden = !isPooch;
    $("#wf-color-label").textContent = isPooch ? "رنگ اول" : "رنگ";

    $("#wf-error").textContent = "";
    $("#wheelItemDialogSubmit").disabled = false;

    $("#wheelItemDialog").showModal();
    setTimeout(function () {
      (isEdit && !isPooch ? $("#wf-name") : $("#wf-count")).focus();
    }, 50);
  }

  function openWheelDeleteDialog(item) {
    askConfirm(
      "حذف جایزه",
      'آیا از حذف «' + item.name + '» از گردونه مطمئن هستید؟ ' +
      'جوایز برده‌شدهٔ قبلی حفظ می‌شوند.',
      function () {
        return call("admin_delete_wheel_item", {
          token: state.adminToken, id: item.id
        }).then(function (r) {
          if (r.ok) {
            toast("جایزه حذف شد.");
            refreshAfterWheelChange();
          }
          return r;
        });
      }
    );
  }

  function refreshAfterWheelChange() {
    call("config").then(function (r) {
      if (r.ok) state.cfg = r;
      fetchWheelItems();
      fetchDashboardData();
    });
  }

  $("#addWheelItemBtn").addEventListener("click", function () {
    openWheelItemDialog(null);
  });
  $("#wheelItemDialogClose").addEventListener("click", function () {
    $("#wheelItemDialog").close();
  });
  $("#wheelItemDialogCancel").addEventListener("click", function () {
    $("#wheelItemDialog").close();
  });

  $("#wheelItemForm").addEventListener("submit", function (e) {
    e.preventDefault();
    var btn = $("#wheelItemDialogSubmit");
    if (btn.disabled) return;
    btn.disabled = true;
    $("#wf-error").textContent = "";

    var isPooch = editingWheelItem && editingWheelItem.is_pooch;
    var payload = {
      token: state.adminToken,
      count: parseInt($("#wf-count").value, 10) || 1,
      color: $("#wf-color").value,
    };
    if (isPooch) {
      payload.id = editingWheelItem.id;
      payload.color2 = $("#wf-color2").value;
    } else {
      payload.name = $("#wf-name").value;
    }

    var method;
    if (!editingWheelItem) method = "admin_create_wheel_item";
    else if (isPooch) method = "admin_update_wheel_item";
    else { payload.id = editingWheelItem.id; method = "admin_update_wheel_item"; }

    call(method, payload).then(function (r) {
      btn.disabled = false;
      if (!r.ok) {
        if (!handleAuthFailure(r)) {
          $("#wf-error").textContent = r.error;
        }
        return;
      }
      $("#wheelItemDialog").close();
      toast(editingWheelItem ? "جایزه ویرایش شد." : "جایزه اضافه شد.");
      refreshAfterWheelChange();
    }, function () {
      btn.disabled = false;
      $("#wf-error").textContent = "مشکلی پیش آمد. دوباره تلاش کنید.";
    });
  });


  /* =====================  Admin — Wheel layout editor  =====================
     A live preview of the wheel under the prize list. Drag one sector onto
     another (or tap one, then tap the other) to swap them. "Save" stores the
     order; the customer wheel uses exactly that order. */
  var layoutEd = {
    server: [], draft: [], colors: {}, poochColors: [], pooch: "",
    selected: null, dragFrom: null, dragging: false, hover: null,
    pt: null, startPt: null,
    canvas: null, wrap: null, statusEl: null,
    saveBtn: null, shuffleBtn: null, revertBtn: null,
    size: 0, R: 0, built: false
  };

  function buildLayoutCard() {
    if (layoutEd.built) return;
    var anchor = $("#wheelItemList");
    if (!anchor) return;
    var host = anchor.closest(".wheel-config-card") || anchor.closest(".card") || anchor.parentNode;

    var card = el("section", "card wheel-config-card");
    card.id = "layoutCard";

    var head = el("div", "card-header-row");
    head.appendChild(el("h3", "", "چیدمان گردونه"));
    card.appendChild(head);

    card.appendChild(el("p", "wheel-hint",
      "یک جایزه را با انگشت بگیرید و روی جایگاه دیگر رها کنید تا جایشان عوض شود " +
      "(یا یک‌بار روی اولی و یک‌بار روی دومی بزنید). مشتری‌ها گردونه را دقیقاً با همین ترتیب می‌بینند."));

    var wrapEl = el("div", "layout-canvas-wrap");
    var canvas = document.createElement("canvas");
    canvas.id = "layoutCanvas";
    wrapEl.appendChild(canvas);
    card.appendChild(wrapEl);

    var statusEl = el("p", "layout-status");
    card.appendChild(statusEl);

    var actions = el("div", "layout-actions");
    var saveBtn = el("button", "btn", "ذخیره چیدمان");
    saveBtn.type = "button";
    var shuffleBtn = el("button", "btn ghost", "چیدمان تصادفی");
    shuffleBtn.type = "button";
    var revertBtn = el("button", "btn ghost", "بازگردانی");
    revertBtn.type = "button";
    var resetBtn = el("button", "btn ghost", "گردونهٔ پیش‌فرض A1");
    resetBtn.type = "button";
    actions.appendChild(saveBtn);
    actions.appendChild(shuffleBtn);
    actions.appendChild(revertBtn);
    actions.appendChild(resetBtn);
    card.appendChild(actions);

    host.parentNode.insertBefore(card, host.nextSibling);

    layoutEd.canvas = canvas; layoutEd.wrap = wrapEl; layoutEd.statusEl = statusEl;
    layoutEd.saveBtn = saveBtn; layoutEd.shuffleBtn = shuffleBtn; layoutEd.revertBtn = revertBtn;
    layoutEd.built = true;

    resetBtn.addEventListener("click", resetWheelToDefault);
    saveBtn.addEventListener("click", saveLayout);
    shuffleBtn.addEventListener("click", shuffleLayout);
    revertBtn.addEventListener("click", function () {
      layoutEd.draft = layoutEd.server.slice();
      layoutEd.selected = null;
      refreshLayoutUI();
    });

    bindLayoutPointer(canvas);
    if (window.ResizeObserver) new ResizeObserver(drawLayout).observe(wrapEl);
    window.addEventListener("resize", drawLayout);
  }

  function setLayoutFromServer(r) {
    buildLayoutCard();
    if (!layoutEd.built) return;
    layoutEd.server = (r.layout || []).slice();
    layoutEd.draft = layoutEd.server.slice();
    layoutEd.colors = r.prizeColors || {};
    layoutEd.poochColors = r.poochColors || ["#262B40", "#1E2336"];
    layoutEd.pooch = r.pooch || "";
    layoutEd.selected = null;
    layoutEd.dragFrom = null; layoutEd.dragging = false; layoutEd.hover = null;
    refreshLayoutUI();
  }

  function layoutIsDirty() {
    return JSON.stringify(layoutEd.draft) !== JSON.stringify(layoutEd.server);
  }

  function layoutConflicts() {
    var g = layoutEd.draft, n = g.length, bad = {}, pairs = 0;
    if (n < 2) return { set: bad, pairs: 0 };
    for (var i = 0; i < n; i++) {
      var j = (i + 1) % n;
      if (g[i] === g[j]) { bad[i] = true; bad[j] = true; pairs++; }
    }
    return { set: bad, pairs: pairs };
  }

  function refreshLayoutUI() {
    var dirty = layoutIsDirty();
    var conf = layoutConflicts();
    var st = layoutEd.statusEl;
    if (st) {
      st.innerHTML = "";
      st.className = "layout-status" + (dirty ? " dirty" : "");
      st.appendChild(document.createTextNode(
        dirty ? "تغییرات هنوز ذخیره نشده است." : "چیدمان ذخیره‌شده."
      ));
      if (conf.pairs) {
        st.appendChild(el("span", "warn",
          fa(conf.pairs) + " جفت جایزهٔ یکسان کنار هم قرار دارند (با رنگ قرمز مشخص شده‌اند)."));
      }
    }
    if (layoutEd.saveBtn) layoutEd.saveBtn.disabled = !dirty;
    if (layoutEd.revertBtn) layoutEd.revertBtn.disabled = !dirty;
    drawLayout();
  }

  function layoutSectorColor(i) {
    var name = layoutEd.draft[i];
    if (name === layoutEd.pooch) return layoutEd.poochColors[(i >> 1) % 2] || "#262B40";
    return layoutEd.colors[name] || "#888888";
  }

  function drawLayout() {
    var c = layoutEd.canvas;
    if (!c || !layoutEd.wrap) return;
    var size = Math.floor(Math.min(layoutEd.wrap.clientWidth || 0, 440));
    if (size < 120) return;
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    c.style.width = size + "px"; c.style.height = size + "px";
    c.width = c.height = Math.round(size * dpr);
    var ctx = c.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    var g = layoutEd.draft, n = g.length;
    var cx = size / 2, cy = size / 2 + 6;
    var R = size / 2 - 14;
    layoutEd.size = size; layoutEd.R = R; layoutEd.cy = cy;

    if (!n) {
      ctx.fillStyle = "#9298A8";
      ctx.font = "700 14px " + CANVAS_FONT;
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText("هنوز جایزه‌ای روی گردونه نیست.", cx, cy);
      return;
    }

    var step = Math.PI * 2 / n, top = -Math.PI / 2, i;
    var conf = layoutConflicts().set;

    // gold rim
    ctx.fillStyle = "#C99A42";
    ctx.beginPath(); ctx.arc(cx, cy, R + 6, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = "#0A0C11";
    ctx.beginPath(); ctx.arc(cx, cy, R + 2, 0, Math.PI * 2); ctx.fill();

    // sectors
    for (i = 0; i < n; i++) {
      var base = layoutSectorColor(i);
      ctx.globalAlpha = (layoutEd.dragging && layoutEd.dragFrom === i) ? 0.35 : 1;
      ctx.fillStyle = base;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R, top + i * step, top + (i + 1) * step);
      ctx.closePath();
      ctx.fill();
    }
    ctx.globalAlpha = 1;

    // dividers
    ctx.strokeStyle = "rgba(255,255,255,.14)";
    ctx.lineWidth = 1;
    for (i = 0; i < n; i++) {
      var a = top + i * step;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.lineTo(cx + R * Math.cos(a), cy + R * Math.sin(a));
      ctx.stroke();
    }

    // labels
    var fs = Math.max(8, Math.min(14, R * 0.075));
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (i = 0; i < n; i++) {
      var mid = top + (i + 0.5) * step, col = layoutSectorColor(i);
      ctx.save();
      ctx.translate(cx + R * 0.64 * Math.cos(mid), cy + R * 0.64 * Math.sin(mid));
      ctx.rotate(mid + (Math.cos(mid) < 0 ? Math.PI : 0));
      ctx.fillStyle = labelColor(col);
      ctx.globalAlpha = (layoutEd.dragging && layoutEd.dragFrom === i) ? 0.35 : 1;
      var f = fs;
      ctx.font = "700 " + f + "px " + CANVAS_FONT;
      var maxW = R * 0.58, tw = ctx.measureText(g[i]).width;
      if (tw > maxW) { f = Math.max(7, fs * maxW / tw); ctx.font = "700 " + f + "px " + CANVAS_FONT; }
      ctx.fillText(g[i], 0, 0);
      ctx.restore();
    }
    ctx.globalAlpha = 1;

    // outlines helper
    function outline(idx, color, width) {
      ctx.strokeStyle = color; ctx.lineWidth = width; ctx.lineJoin = "round";
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, R - width / 2, top + idx * step, top + (idx + 1) * step);
      ctx.closePath();
      ctx.stroke();
    }
    for (i = 0; i < n; i++) if (conf[i]) outline(i, "#E66C70", 2.5);
    if (layoutEd.selected !== null && layoutEd.selected < n) outline(layoutEd.selected, "#F4D18A", 3.5);
    if (layoutEd.dragging && layoutEd.hover !== null && layoutEd.hover !== layoutEd.dragFrom) {
      outline(layoutEd.hover, "#FFFFFF", 3.5);
    }

    // hub
    ctx.fillStyle = "#0E1118";
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.13, 0, Math.PI * 2); ctx.fill();
    ctx.strokeStyle = "#C99A42"; ctx.lineWidth = 2;
    ctx.beginPath(); ctx.arc(cx, cy, R * 0.13, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = "#F4D18A";
    ctx.font = "700 " + Math.max(10, R * 0.09) + "px " + CANVAS_FONT;
    ctx.fillText(fa(n), cx, cy);

    // pointer marker at the top (where the real pointer sits)
    ctx.fillStyle = "#E66C70";
    ctx.beginPath();
    ctx.moveTo(cx - 9, cy - R - 12);
    ctx.lineTo(cx + 9, cy - R - 12);
    ctx.lineTo(cx, cy - R + 2);
    ctx.closePath();
    ctx.fill();

    // ghost under the finger while dragging
    if (layoutEd.dragging && layoutEd.pt && layoutEd.dragFrom !== null) {
      var name = g[layoutEd.dragFrom], gc = layoutSectorColor(layoutEd.dragFrom);
      ctx.font = "700 13px " + CANVAS_FONT;
      var w = Math.max(54, ctx.measureText(name).width + 22), h = 30;
      var gx = Math.max(w / 2 + 2, Math.min(size - w / 2 - 2, layoutEd.pt.x));
      var gy = Math.max(h / 2 + 2, Math.min(size - h / 2 - 2, layoutEd.pt.y - 34));
      ctx.save();
      ctx.shadowColor = "rgba(0,0,0,.5)"; ctx.shadowBlur = 10;
      ctx.fillStyle = gc;
      ctx.beginPath();
      var x0 = gx - w / 2, y0 = gy - h / 2, rr = 15;
      ctx.moveTo(x0 + rr, y0);
      ctx.lineTo(x0 + w - rr, y0); ctx.arc(x0 + w - rr, y0 + rr, rr, -Math.PI / 2, Math.PI / 2);
      ctx.lineTo(x0 + rr, y0 + h); ctx.arc(x0 + rr, y0 + rr, rr, Math.PI / 2, Math.PI * 1.5);
      ctx.closePath(); ctx.fill();
      ctx.restore();
      ctx.strokeStyle = "#F4D18A"; ctx.lineWidth = 1.5; ctx.stroke();
      ctx.fillStyle = labelColor(gc);
      ctx.textAlign = "center"; ctx.textBaseline = "middle";
      ctx.fillText(name, gx, gy);
    }
  }

  function layoutHit(pt) {
    var n = layoutEd.draft.length;
    if (!n || !layoutEd.R) return null;
    var cx = layoutEd.size / 2, cy = layoutEd.cy;
    var dx = pt.x - cx, dy = pt.y - cy;
    var dist = Math.sqrt(dx * dx + dy * dy);
    if (dist > layoutEd.R + 4 || dist < layoutEd.R * 0.13) return null;
    var ang = Math.atan2(dy, dx) + Math.PI / 2;
    ang = ((ang % (Math.PI * 2)) + Math.PI * 2) % (Math.PI * 2);
    var idx = Math.floor(ang / (Math.PI * 2 / n));
    return Math.min(n - 1, idx);
  }

  function swapSectors(a, b) {
    var g = layoutEd.draft, t = g[a];
    g[a] = g[b]; g[b] = t;
  }

  function layoutPointFrom(clientX, clientY) {
    var rect = layoutEd.canvas.getBoundingClientRect();
    return { x: clientX - rect.left, y: clientY - rect.top };
  }

  function layoutDown(pt) {
    var idx = layoutHit(pt);
    if (idx === null) return false;
    layoutEd.dragFrom = idx;
    layoutEd.startPt = pt; layoutEd.pt = pt;
    layoutEd.dragging = false; layoutEd.hover = idx;
    return true;
  }
  function layoutMove(pt) {
    if (layoutEd.dragFrom === null) return;
    layoutEd.pt = pt;
    if (!layoutEd.dragging) {
      var dx = pt.x - layoutEd.startPt.x, dy = pt.y - layoutEd.startPt.y;
      if (Math.sqrt(dx * dx + dy * dy) > 8) layoutEd.dragging = true;
    }
    if (layoutEd.dragging) {
      layoutEd.hover = layoutHit(pt);
      drawLayout();
    }
  }
  function layoutUp(pt) {
    var from = layoutEd.dragFrom;
    if (from === null) return;
    var wasDragging = layoutEd.dragging;
    var target = layoutHit(pt || layoutEd.pt);
    layoutEd.dragFrom = null; layoutEd.dragging = false; layoutEd.hover = null;
    if (wasDragging) {
      if (target !== null && target !== from) swapSectors(from, target);
      layoutEd.selected = null;
    } else if (layoutEd.selected === null) {
      layoutEd.selected = from;
    } else if (layoutEd.selected === from) {
      layoutEd.selected = null;
    } else {
      swapSectors(layoutEd.selected, from);
      layoutEd.selected = null;
    }
    refreshLayoutUI();
  }
  function layoutCancel() {
    layoutEd.dragFrom = null; layoutEd.dragging = false; layoutEd.hover = null;
    drawLayout();
  }

  // Touch + mouse (no Pointer Events: old Android WebViews may not have them).
  function bindLayoutPointer(canvas) {
    canvas.addEventListener("touchstart", function (e) {
      if (!e.touches || e.touches.length !== 1) return;
      var t = e.touches[0];
      if (layoutDown(layoutPointFrom(t.clientX, t.clientY))) e.preventDefault();
    }, { passive: false });
    canvas.addEventListener("touchmove", function (e) {
      if (layoutEd.dragFrom === null) return;
      e.preventDefault();
      var t = e.touches[0];
      layoutMove(layoutPointFrom(t.clientX, t.clientY));
    }, { passive: false });
    canvas.addEventListener("touchend", function (e) {
      if (layoutEd.dragFrom === null) return;
      e.preventDefault();
      var t = e.changedTouches[0];
      layoutUp(layoutPointFrom(t.clientX, t.clientY));
    }, { passive: false });
    canvas.addEventListener("touchcancel", layoutCancel);

    canvas.addEventListener("mousedown", function (e) {
      if (e.button !== 0) return;
      if (!layoutDown(layoutPointFrom(e.clientX, e.clientY))) return;
      e.preventDefault();
      function move(ev) { layoutMove(layoutPointFrom(ev.clientX, ev.clientY)); }
      function up(ev) {
        document.removeEventListener("mousemove", move);
        document.removeEventListener("mouseup", up);
        layoutUp(layoutPointFrom(ev.clientX, ev.clientY));
      }
      document.addEventListener("mousemove", move);
      document.addEventListener("mouseup", up);
    });
  }

  function saveLayout() {
    var btn = layoutEd.saveBtn;
    if (!layoutIsDirty() || btn.disabled) return;
    btn.disabled = true;
    call("admin_save_layout", {
      token: state.adminToken, layout: layoutEd.draft
    }).then(function (r) {
      if (!r.ok) {
        btn.disabled = false;
        if (!handleAuthFailure(r)) toast(r.error || "ذخیره نشد.");
        return;
      }
      toast(r.duplicates
        ? "چیدمان ذخیره شد. توجه: چند جایزهٔ یکسان کنار هم هستند."
        : "چیدمان ذخیره شد.");
      refreshAfterWheelChange();
    });
  }

  function resetWheelToDefault() {
    askConfirm(
      "بازگشت به گردونهٔ پیش‌فرض A1",
      "همهٔ جوایز، رنگ‌ها و چیدمان فعلی گردونه با گردونهٔ استاندارد A1 (۱۹ بخش شاد و رنگی) " +
      "جایگزین می‌شود. فاکتورها و نتیجهٔ بازی مشتری‌ها حذف نمی‌شود.",
      function () {
        return call("admin_reset_wheel", { token: state.adminToken }).then(function (r) {
          if (r.ok) {
            toast("گردونهٔ پیش‌فرض A1 برگردانده شد.");
            refreshAfterWheelChange();
          }
          return r;
        });
      }
    );
  }

  function shuffleLayout() {
    if (layoutEd.shuffleBtn.disabled) return;
    layoutEd.shuffleBtn.disabled = true;
    call("admin_shuffle_wheel", { token: state.adminToken }).then(function (r) {
      layoutEd.shuffleBtn.disabled = false;
      if (!r.ok) {
        if (!handleAuthFailure(r)) toast(r.error || "انجام نشد.");
        return;
      }
      toast("چیدمان تصادفی جدید ساخته شد.");
      refreshAfterWheelChange();
    });
  }


  /* =====================  Admin — Purchase sections  =====================
     One row per purchase section with its invoice count and a delete button
     that removes every invoice of that section (daily reset). */
  var secCard = null, secList = null;

  function buildSectionsCard() {
    if (secCard) return true;
    var anchor = $("#wheelItemList");
    var wheelCard = anchor && (anchor.closest(".wheel-config-card") || anchor.closest(".card"));
    if (!wheelCard) return false;

    secCard = el("section", "card wheel-config-card");
    secCard.id = "sectionsCard";
    var head = el("div", "card-header-row");
    head.appendChild(el("h3", "", "بخش‌های خرید"));
    secCard.appendChild(head);
    secCard.appendChild(el("p", "wheel-hint",
      "با زدن «حذف»، همهٔ فاکتورهای ثبت‌شده برای آن بخش پاک می‌شود و آمارش صفر می‌شود. " +
      "برای بخش‌هایی که فاکتورهایشان هر روز صفر می‌شود کاربرد دارد."));
    secList = el("ul", "section-list");
    secCard.appendChild(secList);
    wheelCard.parentNode.insertBefore(secCard, wheelCard);
    return true;
  }

  function renderSections(sections) {
    if (!buildSectionsCard()) return;
    secList.innerHTML = "";
    sections.forEach(function (s) {
      var li = el("li", "section-row");
      li.appendChild(el("span", "section-name", s.section));

      var meta = s.total
        ? fa(s.total) + " فاکتور · " + fa(s.played) + " بازی‌شده · " + fa(s.wins) + " برنده"
        : "بدون فاکتور";
      li.appendChild(el("span", "section-meta", meta));

      var del = el("button", "section-del", "حذف");
      del.type = "button";
      del.disabled = !s.total;
      del.addEventListener("click", function () { confirmDeleteSection(s); });
      li.appendChild(del);
      secList.appendChild(li);
    });
  }

  function confirmDeleteSection(s) {
    askConfirm(
      "حذف فاکتورهای «" + s.section + "»",
      "همهٔ " + fa(s.total) + " فاکتور ثبت‌شده برای بخش «" + s.section + "» " +
      "(شامل بازی‌شده‌ها و برنده‌ها) برای همیشه حذف می‌شود و آمار این بخش صفر می‌شود. " +
      "این کار قابل بازگشت نیست.",
      function () {
        return call("admin_delete_section", {
          token: state.adminToken, purchase_section: s.section
        }).then(function (r) {
          if (r.ok) {
            toast(fa(r.deleted) + " فاکتور از بخش «" + s.section + "» حذف شد.");
            fetchDashboardData();
          }
          return r;
        });
      }
    );
  }


  /* =====================  Admin — Backup & restore  =====================
     Export: one .json file with everything is saved into the phone's Download
     folder. Restore: pick that file again (also possible on a fresh install,
     straight from the admin setup screen). */
  var bk = { card: null, statusEl: null, exportBtn: null, importBtn: null,
             restoreLink: null, busy: false, initialized: false };

  function setBackupStatus(text, cls) {
    if (!bk.statusEl) return;
    bk.statusEl.className = "backup-status" + (cls ? " " + cls : "");
    bk.statusEl.textContent = text || "";
  }

  function setBackupBusy(on) {
    bk.busy = on;
    if (bk.exportBtn) bk.exportBtn.disabled = on;
    if (bk.importBtn) bk.importBtn.disabled = on;
    if (bk.restoreLink) bk.restoreLink.disabled = on;
  }

  function buildBackupCard() {
    if (bk.card) return;
    var anchor = $("#wheelItemList");
    var wheelCard = anchor && (anchor.closest(".wheel-config-card") || anchor.closest(".card"));
    if (!wheelCard) return;

    var card = el("section", "card wheel-config-card");
    card.id = "backupCard";
    var head = el("div", "card-header-row");
    head.appendChild(el("h3", "", "پشتیبان‌گیری از اطلاعات"));
    card.appendChild(head);
    card.appendChild(el("p", "wheel-hint",
      "همهٔ اطلاعات (مشتری‌ها، نتیجهٔ بازی‌ها، جوایز، چیدمان گردونه و رمز ادمین) در یک فایل بکاپ (JSON) " +
      "داخل پوشهٔ Download گوشی ذخیره می‌شود. بعد از نصب دوبارهٔ برنامه، همین فایل را با " +
      "«بازیابی از فایل بکاپ» انتخاب کنید تا همه‌چیز برگردد."));

    var actions = el("div", "layout-actions");
    var exportBtn = el("button", "btn", "ذخیرهٔ بکاپ در Download");
    exportBtn.type = "button";
    var importBtn = el("button", "btn ghost", "بازیابی از فایل بکاپ");
    importBtn.type = "button";
    actions.appendChild(exportBtn);
    actions.appendChild(importBtn);
    card.appendChild(actions);

    var statusEl = el("p", "backup-status");
    card.appendChild(statusEl);

    wheelCard.parentNode.insertBefore(card, wheelCard.nextSibling);
    bk.card = card; bk.statusEl = statusEl;
    bk.exportBtn = exportBtn; bk.importBtn = importBtn;

    exportBtn.addEventListener("click", exportBackup);
    importBtn.addEventListener("click", function () { startRestore(); });
  }

  // Poll the native "save as" / "pick file" screen until the user is done.
  function pollBackupStatus(onDone) {
    var started = Date.now();
    (function tick() {
      call("admin_backup_status", { token: state.adminToken }).then(function (r) {
        if (!r.ok) { onDone(r); return; }
        if (r.state === "waiting" && Date.now() - started < 5 * 60 * 1000) {
          setTimeout(tick, 800);
          return;
        }
        onDone(r);
      });
    })();
  }

  function exportBackup() {
    if (bk.busy) return;
    setBackupBusy(true);
    setBackupStatus("در حال ساخت بکاپ…");
    call("admin_backup_export", { token: state.adminToken }).then(function (r) {
      if (!r.ok) {
        setBackupBusy(false);
        if (!handleAuthFailure(r)) setBackupStatus(r.error || "ذخیرهٔ بکاپ انجام نشد.", "err");
        return;
      }
      if (!r.pending) {
        setBackupBusy(false);
        setBackupStatus("ذخیره شد: " + r.filename + " (" + (r.where || "Download") + ")", "ok");
        toast("بکاپ در " + (r.where || "Download") + " ذخیره شد.");
        return;
      }
      setBackupStatus("در صفحهٔ باز شده، «ذخیره» را بزنید (ترجیحاً پوشهٔ Download)…");
      pollBackupStatus(function (st) {
        setBackupBusy(false);
        if (st.state === "saved") {
          setBackupStatus("ذخیره شد: " + (st.name || r.filename), "ok");
          toast("بکاپ ذخیره شد.");
        } else if (st.state === "cancelled") {
          setBackupStatus("ذخیره لغو شد. بکاپی ساخته نشد.", "err");
        } else {
          setBackupStatus(st.error || "ذخیرهٔ بکاپ انجام نشد.", "err");
        }
      });
    });
  }

  // Same confirm dialog as for deletions, with its own button label.
  function askConfirmLabeled(title, message, label, action) {
    var btn = $("#confirmDelete"), dlg = $("#confirmDialog");
    var original = btn.textContent;
    btn.textContent = label;
    function restoreLabel() {
      btn.textContent = original;
      dlg.removeEventListener("close", restoreLabel);
    }
    dlg.addEventListener("close", restoreLabel);
    askConfirm(title, message, action);
  }

  function startRestore() {
    if (bk.busy) return;
    setBackupBusy(true);
    setBackupStatus("در حال جستجوی فایل بکاپ در پوشهٔ Download…");
    call("admin_backup_pick", { token: state.adminToken }).then(function (r) {
      if (!r.ok) {
        setBackupBusy(false);
        if (!handleAuthFailure(r)) setBackupStatus(r.error || "انتخاب فایل انجام نشد.", "err");
        return;
      }
      pollBackupStatus(function (st) {
        setBackupBusy(false);
        if (st.state === "picked" && st.summary) {
          setBackupStatus("");
          confirmRestore(st);
        } else if (st.state === "cancelled") {
          setBackupStatus("انتخاب فایل لغو شد.");
        } else {
          setBackupStatus(st.error || "فایل بکاپ خوانده نشد.", "err");
        }
      });
    });
  }

  function confirmRestore(st) {
    var sm = st.summary;
    askConfirmLabeled(
      "بازیابی از بکاپ",
      "فایل «" + (st.name || "backup.json") + "» شامل " + fa(sm.customers) + " مشتری (" +
      fa(sm.played) + " نفر بازی کرده) و " + fa(sm.prizes) + " جایزه است. " +
      "همهٔ اطلاعات فعلی برنامه (از جمله رمز ادمین) با این فایل جایگزین می‌شود. " +
      "قبل از آن یک نسخهٔ امن از اطلاعات فعلی داخل برنامه نگه‌داری می‌شود.",
      "بازیابی",
      function () {
        return call("admin_backup_import", { token: state.adminToken }).then(function (r) {
          if (r.ok) {
            toast("بازیابی انجام شد. با اطلاعات ادمینِ بکاپ وارد شوید.");
            state.adminToken = null;
            ensureConfig(true).then(function (ok) {
              if (ok) populateSectionOptions($("#purchaseSection"), "", false);
            });
            checkAdminStatus();
          }
          return r;
        });
      }
    );
  }

  // Fresh install: "restore" right on the admin setup screen.
  function buildRestoreLink() {
    if (bk.restoreLink) return;
    var form = $("#adminAuthForm");
    if (!form || !form.parentNode) return;
    var btn = el("button", "btn ghost restore-link", "بازیابی از فایل بکاپ (بعد از نصب مجدد)");
    btn.type = "button";
    btn.hidden = true;
    btn.addEventListener("click", function () {
      var err = $("#adminAuthError");
      if (bk.busy) return;

      // Pick + preview + restore. `token` is null on a fresh install
      // (no admin yet), otherwise the session we just logged in with.
      function run(token) {
        bk.busy = true; btn.disabled = true;
        state.adminToken = token;
        err.textContent = "در حال جستجوی فایل بکاپ در پوشهٔ Download…";
        function done(msg) {
          bk.busy = false; btn.disabled = false;
          if (msg !== null) { err.textContent = msg; state.adminToken = null; }
        }
        call("admin_backup_pick", { token: token }).then(function (r) {
          if (!r.ok) { done(r.error || "انتخاب فایل انجام نشد."); return; }
          var started = Date.now();
          (function tick() {
            call("admin_backup_status", { token: token }).then(function (st) {
              if (st.ok && st.state === "waiting" && Date.now() - started < 5 * 60 * 1000) {
                setTimeout(tick, 800); return;
              }
              if (st.ok && st.state === "picked" && st.summary) {
                err.textContent = "";
                done(null);
                confirmRestore(st);
              } else if (st.ok && st.state === "cancelled") {
                done("انتخاب فایل لغو شد.");
              } else {
                done(st.error || "فایل بکاپ خوانده نشد.");
              }
            });
          })();
        });
      }

      if (!bk.initialized) { run(null); return; }

      // The app already has an admin: restoring overwrites everything, so
      // ask for the current admin username + password first.
      var user = $("#adminUser").value.trim();
      var pass = $("#adminPass").value;
      if (!user || !pass) {
        err.textContent = "اول نام کاربری و رمز ادمین فعلی را بنویسید، بعد «بازیابی» را بزنید.";
        return;
      }
      bk.busy = true; btn.disabled = true; err.textContent = "";
      call("admin_login", { username: user, password: pass }).then(function (r) {
        bk.busy = false; btn.disabled = false;
        if (!r.ok) { err.textContent = r.error; return; }
        run(r.token);
      });
    });
    form.parentNode.insertBefore(btn, form.nextSibling);
    bk.restoreLink = btn;
  }

  /* =====================  Generic Confirm  ===================== */
  var pendingConfirm = null;

  function askConfirm(title, message, action) {
    $("#confirmTitle").textContent = title;
    $("#confirmMessage").textContent = message;
    $("#confirmError").textContent = "";
    $("#confirmDelete").disabled = false;
    pendingConfirm = action;
    $("#confirmDialog").showModal();
  }

  $("#confirmCancel").addEventListener("click", function () {
    pendingConfirm = null;
    $("#confirmDialog").close();
  });

  $("#confirmDelete").addEventListener("click", function () {
    if (!pendingConfirm) return;
    var btn = $("#confirmDelete");
    btn.disabled = true;
    $("#confirmError").textContent = "";

    pendingConfirm().then(function (r) {
      btn.disabled = false;
      if (!r || !r.ok) {
        if (r && handleAuthFailure(r)) return;
        $("#confirmError").textContent = (r && r.error) || "مشکلی پیش آمد.";
        return;
      }
      pendingConfirm = null;
      $("#confirmDialog").close();
    }, function () {
      btn.disabled = false;
      $("#confirmError").textContent = "مشکلی پیش آمد. دوباره تلاش کنید.";
    });
  });

  /* =====================  wheel drawing  ===================== */
  var wheel = $("#wheel"), wrap = $("#wheelWrap"), board = $("#board");
  var pointerEl = document.querySelector(".wheel-wrap .pointer");
  var viewWheel = $("#view-wheel");
  var fly = { on: false, x: 0, y: 0, s: 1, raf: 0 };   // wheel "stage" move
  var intro = { raf: 0, id: 0, running: false };        // wheel entrance
  var CANVAS_FONT = 'Vazirmatn, "Segoe UI", Tahoma, sans-serif';

  function rgb(hex) {
    var n = parseInt(hex.slice(1), 16);
    return [(n >> 16) & 255, (n >> 8) & 255, n & 255];
  }
  function shade(hex, amt) {
    var c = rgb(hex);
    function clamp(v) { return Math.max(0, Math.min(255, Math.round(v))); }
    return "rgb(" + clamp(c[0] + 255 * amt) + "," +
                    clamp(c[1] + 255 * amt) + "," +
                    clamp(c[2] + 255 * amt) + ")";
  }
  function sectorColor(i) {
    var cfg = state.cfg, g = cfg.gifts[i];
    return g === cfg.pooch ? cfg.poochColors[(i >> 1) % 2] : (cfg.prizeColors[g] || "#888888");
  }
  function labelColor(hex) {
    var c = rgb(hex), lum = (0.299 * c[0] + 0.587 * c[1] + 0.114 * c[2]) / 255;
    return lum > 0.48 ? "#121417" : "#F2F1ED";
  }

  // Fingerprint of everything the wheel picture depends on. Used to know
  // when the canvas is stale (e.g. admin changed prizes after the last draw).
  var drawnSig = "";
  function wheelSig() {
    var c = state.cfg || {};
    return JSON.stringify([c.gifts, c.prizeColors, c.poochColors, c.pooch]);
  }

  // `intro` (optional) = { elapsed, stagger, dur } in ms: sectors pop in one by one.
  function drawWheel(intro) {
    if (!state.cfg || !state.cfg.gifts || !state.cfg.gifts.length) return;
    var size = wrap.clientWidth;
    if (size < 40) return;
    drawnSig = wheelSig();
    var dpr = Math.min(window.devicePixelRatio || 1, 3);
    var px0 = Math.round(size * dpr);
    if (wheel.width !== px0) wheel.width = wheel.height = px0;
    var ctx = wheel.getContext("2d");
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, size, size);

    var gifts = state.cfg.gifts, n = gifts.length, step = Math.PI * 2 / n;
    var cx = size / 2, cy = size / 2;
    var outer = size / 2 - size * 0.03;
    var rimWidth = outer * 0.055;
    var rimInner = outer - rimWidth;
    var innerAccent = outer * 0.04;
    var radius = rimInner - innerAccent;
    var top = -Math.PI / 2;
    // 0..1 progress of sector i during the entrance (always 1 when drawing normally)
    var reveal = function (i) {
      if (!intro) return 1;
      var k = (intro.elapsed - i * intro.stagger) / intro.dur;
      return k <= 0 ? 0 : (k >= 1 ? 1 : k);
    };

    ctx.save();
    ctx.shadowColor = "rgba(0,0,0,.45)";
    ctx.shadowBlur = size * 0.04;
    ctx.shadowOffsetY = size * 0.015;
    var rimGrad = ctx.createLinearGradient(0, 0, size, size);
    rimGrad.addColorStop(0, "#F4D18A");
    rimGrad.addColorStop(0.35, "#E8B85A");
    rimGrad.addColorStop(0.7, "#C99A42");
    rimGrad.addColorStop(1, "#8C6B2A");
    ctx.fillStyle = rimGrad;
    ctx.beginPath(); ctx.arc(cx, cy, outer, 0, Math.PI * 2); ctx.fill();
    ctx.restore();

    ctx.fillStyle = "#0E1118";
    ctx.beginPath(); ctx.arc(cx, cy, rimInner, 0, Math.PI * 2); ctx.fill();

    var accentGrad = ctx.createLinearGradient(0, 0, size, size);
    accentGrad.addColorStop(0, "#E8B85A");
    accentGrad.addColorStop(0.5, "#F4D18A");
    accentGrad.addColorStop(1, "#C99A42");
    ctx.fillStyle = accentGrad;
    ctx.beginPath(); ctx.arc(cx, cy, rimInner, 0, Math.PI * 2); ctx.fill();

    ctx.fillStyle = "#0A0C11";
    ctx.beginPath(); ctx.arc(cx, cy, radius, 0, Math.PI * 2); ctx.fill();

    for (var i = 0; i < n; i++) {
      var rk = reveal(i);
      if (rk <= 0) continue;
      var rr = radius * (intro ? 0.55 + 0.45 * (1 - Math.pow(1 - rk, 3)) : 1);
      var base = sectorColor(i);
      var grad = ctx.createRadialGradient(cx, cy, rr * 0.14, cx, cy, rr);
      grad.addColorStop(0, shade(base, -0.20));
      grad.addColorStop(0.55, base);
      grad.addColorStop(1, shade(base, 0.10));
      ctx.save();
      ctx.globalAlpha = intro ? Math.min(1, rk * 2.2) : 1;
      ctx.fillStyle = grad;
      ctx.beginPath();
      ctx.moveTo(cx, cy);
      ctx.arc(cx, cy, rr, top + i * step, top + (i + 1) * step);
      ctx.closePath();
      ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = "rgba(255,255,255,.10)";
    ctx.lineWidth = Math.max(0.8, outer * 0.0025);
    for (i = 0; i < n; i++) {
      if (reveal(i) < 0.5) continue;
      var a = top + i * step;
      ctx.beginPath();
      ctx.moveTo(cx + radius * 0.08 * Math.cos(a), cy + radius * 0.08 * Math.sin(a));
      ctx.lineTo(cx + radius * Math.cos(a), cy + radius * Math.sin(a));
      ctx.stroke();
    }

    var fs = Math.max(10, radius * 0.075);
    ctx.font = "700 " + fs + "px " + CANVAS_FONT;
    ctx.textAlign = "center"; ctx.textBaseline = "middle";
    for (i = 0; i < n; i++) {
      var mid = top + (i + 0.5) * step, col = sectorColor(i);
      var lk = reveal(i);
      if (lk < 0.4) continue;
      ctx.save();
      ctx.translate(cx + radius * 0.66 * Math.cos(mid), cy + radius * 0.66 * Math.sin(mid));
      ctx.rotate(mid + (Math.cos(mid) < 0 ? Math.PI : 0));
      ctx.fillStyle = labelColor(col);
      ctx.globalAlpha = (gifts[i] === state.cfg.pooch ? 0.9 : 1) *
                        (intro ? Math.min(1, (lk - 0.4) / 0.6) : 1);
      ctx.shadowColor = "rgba(0,0,0,.4)";
      ctx.shadowBlur = Math.max(1, fs * 0.18);
      var maxW = radius * 0.56, tw = ctx.measureText(gifts[i]).width;
      if (tw > maxW) {
        ctx.font = "700 " + Math.max(8, fs * maxW / tw) + "px " + CANVAS_FONT;
      }
      ctx.fillText(gifts[i], 0, 0);
      ctx.restore();
    }

    var pegR = outer - rimWidth * 0.5;
    var pegSize = Math.max(2.4, rimWidth * 0.24);
    for (i = 0; i < n; i++) {
      var pk = reveal(i);
      if (pk <= 0) continue;
      ctx.save();
      ctx.globalAlpha = intro ? Math.min(1, pk * 2) : 1;
      var b = top + i * step;
      var px = cx + pegR * Math.cos(b);
      var py = cy + pegR * Math.sin(b);
      ctx.fillStyle = "rgba(0,0,0,.5)";
      ctx.beginPath(); ctx.arc(px, py + 1, pegSize * 1.05, 0, Math.PI * 2); ctx.fill();
      var pegGrad = ctx.createRadialGradient(
        px - pegSize * 0.4, py - pegSize * 0.4, 0, px, py, pegSize
      );
      pegGrad.addColorStop(0, "#FFF6DE");
      pegGrad.addColorStop(0.55, "#F4D18A");
      pegGrad.addColorStop(1, "#8C6B2A");
      ctx.fillStyle = pegGrad;
      ctx.beginPath(); ctx.arc(px, py, pegSize, 0, Math.PI * 2); ctx.fill();
      ctx.restore();
    }

    ctx.strokeStyle = "rgba(255,255,255,.18)";
    ctx.lineWidth = 1;
    ctx.beginPath(); ctx.arc(cx, cy, outer - 0.5, 0, Math.PI * 2); ctx.stroke();
  }

  function fitWheel() {
    fitWheelCore();
    if (fly.on && !fly.raf) {            // keep the wheel centred after a resize / rotation
      var t = flyTarget();
      fly.x = t.x; fly.y = t.y; fly.s = t.s;
      applyFly();
    }
  }
  function fitWheelCore() {
    if (state.view !== "wheel") return;
    var cs = getComputedStyle(board);
    var w = board.clientWidth - (parseFloat(cs.paddingLeft) || 0) - (parseFloat(cs.paddingRight) || 0);
    var h = board.clientHeight - (parseFloat(cs.paddingTop) || 0) - (parseFloat(cs.paddingBottom) || 0);
    var s = Math.floor(Math.min(w, h, 900) * 0.94);
    s = Math.max(120, s);
    if (wrap.dataset.size === String(s) && drawnSig === wheelSig()) return;
    wrap.dataset.size = String(s);
    wrap.style.setProperty("--wheel", s + "px");
    drawWheel();
  }
  if (window.ResizeObserver) new ResizeObserver(fitWheel).observe(board);
  window.addEventListener("resize", fitWheel);
  window.addEventListener("orientationchange", function () {
    setTimeout(fitWheel, 300);
  });

  /* =====================  spin — real physics  ===================== */
  var spinBtn = $("#spin"), backBtn = $("#back"), statusEl = $("#status");

  var SPIN = {
    angle: 0, velocity: 0, target: 0, duration: 0,
    v0: 0, friction: 0, elapsed: 0,
    active: false, lastPeg: 0, lastTime: 0, raf: 0, done: null, step: 10, wind: 0
  };
  var WIND_DEG = 9;
  var POINTER = { angle: 0, velocity: 0, stiffness: 620, damping: 26, maxTilt: 0.6 };

  function resetRotation() {
    if (SPIN.raf) { cancelAnimationFrame(SPIN.raf); SPIN.raf = 0; }
    SPIN.active = false;
    SPIN.angle = 0; SPIN.velocity = 0; SPIN.elapsed = 0;
    SPIN.lastPeg = 0; SPIN.done = null;
    POINTER.angle = 0; POINTER.velocity = 0;
    wheel.style.transform = "rotate(0deg)";
    if (pointerEl) pointerEl.style.transform = "translateX(-50%) rotate(0deg)";
    // back to the normal (non-stage) position
    if (fly.raf) { cancelAnimationFrame(fly.raf); fly.raf = 0; }
    if (intro.raf) { cancelAnimationFrame(intro.raf); intro.raf = 0; }
    fly.on = false; fly.x = 0; fly.y = 0; fly.s = 1;
    wrap.style.transform = "";
    viewWheel.classList.remove("is-spinning");
  }

  function prepareWheel() {
    $("#welcome").textContent = "خوش آمدید، " + state.name;
    statusEl.textContent = "";
    spinBtn.textContent = "بچرخون!";
    backBtn.disabled = false;
    state.busy = false;
    resetRotation();
    // The spin button wakes up when the entrance animation is over.
    var id = ++intro.id;
    intro.running = !reduceMotion;
    spinBtn.disabled = intro.running;
    if (intro.running) setTimeout(function () { finishIntro(id); }, 3500);   // safety net
  }

  function finishIntro(id) {
    if (id !== intro.id) return;
    intro.running = false;
    if (!state.busy && state.view === "wheel") spinBtn.disabled = false;
  }

  // Sectors appear one by one while the wheel turns into place (CSS does the rest).
  function playWheelIntro() {
    var id = intro.id;
    if (!intro.running || !state.cfg || !state.cfg.gifts || !state.cfg.gifts.length) {
      finishIntro(id); return;
    }
    var n = state.cfg.gifts.length;
    var stagger = Math.min(80, 950 / n), dur = 420, delay = 160;
    var total = (n - 1) * stagger + dur, t0 = 0;
    if (intro.raf) cancelAnimationFrame(intro.raf);
    drawWheel({ elapsed: -1, stagger: stagger, dur: dur });   // empty rim first, no flash
    function frame(now) {
      if (id !== intro.id || state.view !== "wheel") { intro.raf = 0; return; }
      if (!t0) t0 = now;
      var e = now - t0 - delay;
      if (e >= total) { intro.raf = 0; drawWheel(); finishIntro(id); return; }
      drawWheel({ elapsed: Math.max(0, e), stagger: stagger, dur: dur });
      intro.raf = requestAnimationFrame(frame);
    }
    intro.raf = requestAnimationFrame(frame);
  }

  /* ---- "stage": the wheel glides to the middle of the screen while spinning ---- */
  function flyTarget() {
    var cs = getComputedStyle(board), br = board.getBoundingClientRect();
    var pl = parseFloat(cs.paddingLeft) || 0, pr = parseFloat(cs.paddingRight) || 0;
    var pt = parseFloat(cs.paddingTop) || 0, pb = parseFloat(cs.paddingBottom) || 0;
    var cx = br.left + pl + (br.width - pl - pr) / 2;
    var cy = br.top + pt + (br.height - pt - pb) / 2;
    var vw = document.documentElement.clientWidth, vh = window.innerHeight;
    var size = wrap.offsetWidth || 300;
    var s = Math.max(1, Math.min(1.3, Math.min(vw * 0.9, vh * 0.84) / size));
    return { x: vw / 2 - cx, y: vh / 2 + 12 - cy, s: s };   // +12: room for the pointer
  }
  function applyFly() {
    wrap.style.transform = (fly.x || fly.y || fly.s !== 1)
      ? "translate3d(" + fly.x.toFixed(1) + "px," + fly.y.toFixed(1) + "px,0) scale(" + fly.s.toFixed(4) + ")"
      : "";
  }

  // Glide to `tgt`. The pointer hangs from its hinge, so it lags behind the
  // movement and swings back: that is what makes it look physical.
  function flyTo(tgt, ms) {
    return new Promise(function (resolve) {
      if (fly.raf) cancelAnimationFrame(fly.raf);
      var from = { x: fly.x, y: fly.y, s: fly.s };
      var size = wrap.offsetWidth || 300;
      var t0 = 0, prev = 0, prevVx = 0, settled = false;
      function ease(t) { return t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2; }
      function frame(now) {
        if (SPIN.active) { fly.raf = 0; if (!settled) { settled = true; resolve(); } return; }
        if (!t0) { t0 = now; prev = now; }
        var dt = Math.min(Math.max((now - prev) / 1000, 0.001), 0.05);
        prev = now;
        var t = Math.min(1, (now - t0) / ms), e = ease(t);
        var nx = from.x + (tgt.x - from.x) * e;
        var vx = (nx - fly.x) / dt;
        fly.x = nx;
        fly.y = from.y + (tgt.y - from.y) * e;
        fly.s = from.s + (tgt.s - from.s) * e;
        applyFly();
        POINTER.velocity -= (vx - prevVx) / size * 6;
        prevVx = vx;
        stepPointer(dt);
        if (t >= 1 && !settled) { settled = true; resolve(); }
        var pointerRest = Math.abs(POINTER.angle) < 0.002 && Math.abs(POINTER.velocity) < 0.02;
        if (t >= 1 && pointerRest) { fly.raf = 0; return; }
        fly.raf = requestAnimationFrame(frame);
      }
      fly.raf = requestAnimationFrame(frame);
    });
  }
  function enterSpinStage() {
    viewWheel.classList.add("is-spinning");
    fly.on = true;
    if (reduceMotion) return Promise.resolve();
    return flyTo(flyTarget(), 850);
  }
  function leaveSpinStage() {
    fly.on = false;
    if (reduceMotion) { viewWheel.classList.remove("is-spinning"); return; }
    flyTo({ x: 0, y: 0, s: 1 }, 600).then(function () {
      viewWheel.classList.remove("is-spinning");
    });
  }

  function stopSpin() {
    if (SPIN.raf) { cancelAnimationFrame(SPIN.raf); SPIN.raf = 0; }
    SPIN.active = false;
    SPIN.done = null;
  }

  function stepPointer(dt) {
    var p = POINTER;
    p.velocity += (-p.stiffness * p.angle - p.damping * p.velocity) * dt;
    p.angle += p.velocity * dt;
    if (p.angle > p.maxTilt) { p.angle = p.maxTilt; if (p.velocity > 0) p.velocity = 0; }
    if (p.angle < -p.maxTilt) { p.angle = -p.maxTilt; if (p.velocity < 0) p.velocity = 0; }
    if (Math.abs(p.angle) < 0.001 && Math.abs(p.velocity) < 0.01) {
      p.angle = 0; p.velocity = 0;
    }
    var deg = -p.angle * 180 / Math.PI;
    if (pointerEl) pointerEl.style.transform = "translateX(-50%) rotate(" + deg.toFixed(2) + "deg)";
  }

  function tickSpin(now) {
    if (!SPIN.active) return;
    var last = SPIN.lastTime || now;
    var dt = Math.min((now - last) / 1000, 0.05);
    SPIN.lastTime = now;
    SPIN.elapsed += dt;

    if (SPIN.elapsed >= SPIN.duration) {
      SPIN.angle = SPIN.target;
      SPIN.velocity = 0;
    } else {
      var t = SPIN.elapsed;
      SPIN.angle = Math.min(SPIN.target, SPIN.v0 * t - 0.5 * SPIN.friction * t * t);
      SPIN.velocity = Math.max(0, SPIN.v0 - SPIN.friction * t);
    }
    // the little "pull-back" from the wind-up fades out during the first 0.3 s
    var wind = SPIN.wind ? SPIN.wind * Math.pow(Math.max(0, 1 - SPIN.elapsed / 0.3), 2) : 0;
    wheel.style.transform = "rotate(" + (SPIN.angle + wind).toFixed(2) + "deg)";

    var peg = Math.floor(SPIN.angle / SPIN.step);
    if (peg > SPIN.lastPeg) {
      var crossings = Math.min(peg - SPIN.lastPeg, 5);
      SPIN.lastPeg = peg;
      var speed = SPIN.velocity;
      var impulsePerPeg = Math.min(3.2, Math.max(0.6, speed / 280));
      POINTER.velocity += Math.min(8, crossings * impulsePerPeg);
    }

    stepPointer(dt);

    var pointerRest = Math.abs(POINTER.angle) < 0.002 && Math.abs(POINTER.velocity) < 0.02;
    if (SPIN.elapsed >= SPIN.duration && pointerRest) {
      SPIN.active = false;
      if (SPIN.done) { var cb = SPIN.done; SPIN.done = null; cb(); }
      return;
    }
    SPIN.raf = requestAnimationFrame(tickSpin);
  }

  // Small pull-back before the launch, like someone loading the wheel by hand.
  function windUp() {
    return new Promise(function (resolve) {
      if (reduceMotion) { resolve(); return; }
      var t0 = 0, prev = 0, D = 260;
      POINTER.velocity -= 1.2;
      function f(now) {
        if (!t0) { t0 = now; prev = now; }
        var dt = Math.min(Math.max((now - prev) / 1000, 0.001), 0.05);
        prev = now;
        var t = Math.min(1, (now - t0) / D), e = 1 - Math.pow(1 - t, 3);
        wheel.style.transform = "rotate(" + (-WIND_DEG * e).toFixed(2) + "deg)";
        stepPointer(dt);
        if (t < 1) SPIN.raf = requestAnimationFrame(f); else { SPIN.raf = 0; resolve(); }
      }
      SPIN.raf = requestAnimationFrame(f);
    });
  }

  function startSpin(prizeIndex) {
    windUp().then(function () { beginPhysics(prizeIndex); });
  }

  function beginPhysics(prizeIndex) {
    var step = 360 / state.cfg.gifts.length;
    SPIN.step = step;

    var target = (prizeIndex + 0.5) * step + (Math.random() * 0.76 - 0.38) * step;
    var offset = ((360 - target) % 360 + 360) % 360;

    var turns = reduceMotion ? 2 : 7;
    var T = reduceMotion ? 1.4 : 5.5;
    var D = turns * 360 + offset;

    SPIN.target = D;
    SPIN.v0 = 2 * D / T;
    SPIN.friction = 2 * D / (T * T);
    SPIN.duration = T;
    SPIN.elapsed = 0;
    SPIN.lastPeg = 0;
    SPIN.angle = 0;
    SPIN.velocity = SPIN.v0;
    SPIN.lastTime = 0;
    SPIN.wind = reduceMotion ? 0 : -WIND_DEG;
    SPIN.active = true;
    POINTER.angle = 0; POINTER.velocity = 0;

    if (SPIN.raf) cancelAnimationFrame(SPIN.raf);
    SPIN.raf = requestAnimationFrame(tickSpin);
  }

  spinBtn.addEventListener("click", function () {
    if (state.busy || intro.running) return;
    state.busy = true;
    spinBtn.disabled = true; backBtn.disabled = true;
    spinBtn.textContent = "در حال چرخش...";
    statusEl.textContent = "";
    // buttons fade away, the wheel glides to the middle of the screen
    var onStage = enterSpinStage();

    // Refresh config right before spinning, so wheel matches backend.
    call("config").then(function (cfg) {
      var changed = false;
      if (cfg.ok) {
        state.cfg = cfg;
        if (state.view === "wheel" && drawnSig !== wheelSig()) drawWheel();
      }
      return call("spin", { invoice: state.invoice });
    }).then(function (r) {
      if (!r.ok) {
        state.busy = false; backBtn.disabled = false;
        spinBtn.textContent = "استفاده‌شده";
        statusEl.textContent = r.error;
        leaveSpinStage();
        return;
      }

      // Guard against out-of-range index if config changed just now.
      if (!state.cfg.gifts || r.index >= state.cfg.gifts.length) {
        state.busy = false; backBtn.disabled = false;
        spinBtn.textContent = "دوباره";
        statusEl.textContent = "گردونه تغییر کرد. لطفاً دوباره تلاش کنید.";
        spinBtn.disabled = false;
        leaveSpinStage();
        return;
      }

      SPIN.done = function () {
        statusEl.textContent = "چرخ ایستاد.";
        var isWin = r.prize !== state.cfg.pooch;
        var revealEl = $("#prizeReveal");
        var revealText = $("#revealPrizeText");

        revealText.textContent = isWin ? r.prize : "پوچ";
        revealEl.classList.toggle("is-lose", !isWin);

        setTimeout(function () {
          revealEl.classList.add("active");
          setTimeout(function () {
            revealEl.classList.remove("active");
            setTimeout(function () { showResult(r.prize); }, 450);
          }, reduceMotion ? 800 : 1800);
        }, 600);
      };

      onStage.then(function () { startSpin(r.index); });
    });
  });

  backBtn.addEventListener("click", function () { if (!state.busy) logout(); });

  /* =====================  button ripple  ===================== */
  (function () {
    // Press ripple on every .btn
    document.addEventListener("pointerdown", function (e) {
      var b = e.target.closest && e.target.closest(".btn");
      if (!b || b.disabled || reduceMotion) return;
      var r = b.getBoundingClientRect(), d = Math.max(r.width, r.height) * 1.6;
      var sp = document.createElement("span");
      sp.className = "ripple";
      sp.style.width = sp.style.height = d + "px";
      sp.style.left = (e.clientX - r.left - d / 2) + "px";
      sp.style.top = (e.clientY - r.top - d / 2) + "px";
      b.appendChild(sp);
      setTimeout(function () { if (sp.parentNode) sp.parentNode.removeChild(sp); }, 650);
    }, true);
  })();

  /* =====================  result  ===================== */
  function showResult(prize) {
    var win = prize !== state.cfg.pooch;
    var box = $("#result");
    box.dataset.state = win ? "win" : "lose";

    $("#r-name").textContent = state.name;
    $("#r-invoice").textContent = "#" + state.invoice;
    $("#r-note").hidden = win;

    if (win) {
      $("#r-title").textContent = "تبریک!";
      $("#r-sub").textContent = state.name + " شما برنده شدید!";
      $("#r-prize").textContent = prize;
    } else {
      $("#r-title").textContent = "از بازی شما متشکریم!";
      $("#r-sub").textContent = state.name + " امیدواریم خرید خوبی را تجربه کرده باشید";
      $("#r-prize").textContent = "روز خوبی داشته باشید";
    }
    show("result");
    if (win && !reduceMotion) confetti.start();
  }
  $("#again").addEventListener("click", logout);

  /* =====================  confetti  ===================== */
  var confetti = (function () {
    var cv = $("#confetti"), ctx = cv.getContext("2d"), parts = [], raf = 0, W = 0, H = 0, t0 = 0, last = 0;
    var colors = ["#E8B85A", "#F4D18A", "#F2F1ED", "rgba(232,184,90,.6)"];

    function size() {
      var dpr = Math.min(window.devicePixelRatio || 1, 2);
      W = window.innerWidth; H = window.innerHeight;
      cv.width = W * dpr; cv.height = H * dpr;
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    }
    function frame(now) {
      var dt = Math.min((now - last) / 1000, 0.05); last = now;
      ctx.clearRect(0, 0, W, H);
      var alive = false;
      for (var i = 0; i < parts.length; i++) {
        var p = parts[i];
        p.y += p.vy * dt;
        p.x += Math.sin(now / 400 + p.phase) * 40 * dt;
        if (p.y < H + 20) alive = true;
        ctx.fillStyle = p.c; ctx.fillRect(p.x, p.y, 7, 11);
      }
      if (alive && now - t0 < 6000) raf = requestAnimationFrame(frame); else stop();
    }
    function start() {
      stop(); size(); parts = [];
      for (var i = 0; i < 80; i++) {
        parts.push({ x: Math.random() * W, y: -Math.random() * H * 0.6,
                     vy: 90 + Math.random() * 200, phase: Math.random() * 6.28, c: colors[i % 4] });
      }
      t0 = last = performance.now();
      raf = requestAnimationFrame(frame);
    }
    function stop() {
      if (raf) cancelAnimationFrame(raf);
      raf = 0; parts = [];
      ctx.clearRect(0, 0, W || cv.width, H || cv.height);
    }
    return { start: start, stop: stop };
  })();

  /* =====================  login typewriters  ===================== */
  // Neon line: types, holds, erases, types again, forever.
  // Developer line: "$ " prompt + block cursor, types, erases once, types again, then stays.
  loginType = (function () {
    var tagWrap = $("#tagline"), devWrap = $("#devline");
    if (!tagWrap || !devWrap) return loginType;
    var tagEl = tagWrap.querySelector(".tl-text"), devEl = devWrap.querySelector(".term-text");
    var TAG = "شانس خودتو امتحان کن", DEV = "Developer: github.com/CAgent47";
    var token = 0, timers = [];

    var pending = 0;                              // timers still waiting to fire
    function later(fn, ms, my) {
      pending++;
      timers.push(setTimeout(function () {
        pending--;
        if (my === token) fn();
      }, ms));
    }
    function type(el, wrap, text, speed, done, my) {
      var i = 0;
      wrap.classList.add("typing");
      (function step() {
        if (my !== token) return;
        el.textContent = text.slice(0, ++i);
        if (i < text.length) later(step, speed * (0.7 + Math.random() * 0.7), my);
        else { wrap.classList.remove("typing"); if (done) done(); }
      })();
    }
    function erase(el, wrap, text, speed, done, my) {
      var i = text.length;
      wrap.classList.add("typing");
      (function step() {
        if (my !== token) return;
        el.textContent = text.slice(0, --i);
        if (i > 0) later(step, speed, my);
        else { wrap.classList.remove("typing"); if (done) done(); }
      })();
    }

    function tagLoop(my) {
      type(tagEl, tagWrap, TAG, 95, function () {
        later(function () {
          erase(tagEl, tagWrap, TAG, 42, function () {
            later(function () { tagLoop(my); }, 700, my);
          }, my);
        }, 3800, my);
      }, my);
    }
    function devLoop(my) {                       // forever, like the neon line
      type(devEl, devWrap, DEV, 75, function () {
        later(function () {
          erase(devEl, devWrap, DEV, 32, function () {
            later(function () { devLoop(my); }, 600, my);
          }, my);
        }, 3200, my);
      }, my);
    }

    function stop() {
      token++;
      timers.forEach(clearTimeout); timers = []; pending = 0;
      tagWrap.classList.remove("typing"); devWrap.classList.remove("typing");
    }
    function start() {
      stop();
      var my = token;
      if (reduceMotion) { tagEl.textContent = TAG; devEl.textContent = DEV; return; }
      tagEl.textContent = ""; devEl.textContent = "";
      later(function () { tagLoop(my); }, 900, my);
      later(function () { devLoop(my); }, 1500, my);
    }
    start();
    // Safety net: if the loops ever stop while the login screen is showing, restart them.
    setInterval(function () {
      if (!reduceMotion && state.view === "login" && pending === 0) start();
    }, 4000);
    return { start: start, stop: stop };
  })();

  /* =====================  Android back button  ===================== */
  window.__back = function () {
    if (state.view === "wheel") { if (!state.busy) logout(); }
    else if (state.view === "result") logout();
    else if (state.view === "admin-login" || state.view === "admin-dashboard") show("login");
    else call("exit");
  };

  ensureConfig(true).then(function (ok) {
    if (ok) populateSectionOptions($("#purchaseSection"), "", false);
  });

  if (document.fonts && document.fonts.ready) {
    document.fonts.ready.then(function () {
      if (state.view === "wheel") drawWheel();
    }).catch(function () {});
  }
})();
