import videojs from "video.js";
import "videojs-contrib-quality-menu";
import { DateTime } from "luxon";
import mediumZoom from "medium-zoom";
import { merge } from "lodash";
import "videojs-contrib-eme";
import VirtualList from "./virtualizedlist";
import locales from "./locales";
import curatedCountries from "./countries";

const DEFAULT_LOGO = "/assets/icons/favicon.svg";
const escapeHTML = (str = "") => String(str)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");

let ipLocation = await fetch("https://one.one.one.one/cdn-cgi/trace", { signal: AbortSignal.timeout(3000) })
    .then(response => {
        if (!response.ok) return "xx";
        return response.text();
    })
    .then(trace => {
        const line = trace.split("\n").find(el => el.startsWith("loc="));
        const code = line ? line.split("=")[1].toLowerCase() : "xx";
        return code === "gb" ? "uk" : code;
    })
    .catch(() => "xx");

await fetch("/config.json")
    .then(response => response.json())
    .then(json => window["zappr"] = json)
    .catch(err => {
        console.warn(`Can't find config (${err}), using the default`);
        window["zappr"] = {
            "config": {
                "channels": {
                    "host": "/channels"
                },
                "backend": {
                    "host": {
                        "vercel": "https://vercel-api.zappr.stream",
                        "cloudflare": "https://cloudflare-api.zappr.stream",
                        "alwaysdata": "https://zappr.alwaysdata.net"
                    }
                },
                "logos": {
                    "host": "/channels/logos",
                    "optimized": true
                },
                "epg": {
                    "host": ""
                },
                "fast": {
                    "host": "/channels/fast"
                },
                "urgentalerts": {
                    "host": ""
                }
            }
        };
    });

const iptvCountriesIndex = await fetch(`${zappr.config.channels.host}/iptv/countries.json`)
    .then(response => response.ok ? response.json() : {})
    .catch(() => ({}));

const countries = {};
for (const [code, meta] of Object.entries(curatedCountries)) {
    countries[code] = {
        ...meta,
        hasIptv: Boolean(iptvCountriesIndex[code]),
        hasIptvEpg: Boolean(iptvCountriesIndex[code]?.hasEpg)
    };
}
for (const [code, meta] of Object.entries(iptvCountriesIndex)) {
    if (countries[code]) {
        countries[code].iptvCount = meta.count;
        countries[code].hasIptvEpg = Boolean(meta.hasEpg);
        if (!countries[code].flag && meta.flag) countries[code].flag = meta.flag;
    } else {
        countries[code] = {
            name: meta.name,
            flag: meta.flag || "",
            iptvCount: meta.count,
            hasIptv: true,
            hasIptvEpg: Boolean(meta.hasEpg),
            nationalBase: false,
            regions: {}
        };
    }
}

const sortedCountryEntries = Object.entries(countries).sort((a, b) =>
    a[1].name.localeCompare(b[1].name)
);

const isFirstVisit = JSON.stringify(localStorage) === "{}";
const getCountry = () => {
    const saved = localStorage.getItem("country");
    if (saved && countries[saved]) {
        return saved;
    }
    if (ipLocation !== "xx" && countries[ipLocation]) {
        if (countries[ipLocation].nationalBase && countries[ipLocation].regions) {
            const firstGroup = Object.keys(countries[ipLocation].regions)[0];
            if (firstGroup) localStorage.setItem("region", Object.keys(countries[ipLocation].regions[firstGroup])[0]);
        }
        localStorage.setItem("country", ipLocation);
        return ipLocation;
    }
    const fallback = countries["it"] ? "it" : Object.keys(countries)[0];
    localStorage.setItem("country", fallback);
    return fallback;
};
const getLanguage = () => {
    if (new URLSearchParams(location.search).get("androidtv") != null) return "it";
    return localStorage.getItem("language") || (navigator.language || "en").split("-")[0];
};

let selectedCountry = getCountry();
if (!countries[selectedCountry]) {
    selectedCountry = countries["it"] ? "it" : Object.keys(countries)[0];
    localStorage.setItem("country", selectedCountry);
}
let selectedLanguage = getLanguage();
try {
    const regionGroups = countries[selectedCountry].regions || {};
    if (!Object.keys(Object.assign({}, ...Object.keys(regionGroups).map(group => regionGroups[group]))).includes(localStorage.getItem("region"))) {
        localStorage.removeItem("region");
    }
} catch {
    localStorage.removeItem("region");
};
let selectedRegion = localStorage.getItem("region");
let language = selectedLanguage in locales ? selectedLanguage : "en";
let locale = locales[language];

const languageDropdown = document.querySelector("#language");
Object.keys(locales).forEach(lang => {
    languageDropdown.insertAdjacentHTML("beforeend", `<option value="${lang}" ${lang === selectedLanguage ? "selected" : ""}>${locales[lang].languageName}</option>`);
});

const countryDropdown = document.querySelector("#country");
const countryPickerBtn = document.querySelector("#country-picker-btn");
const countryPickerCurrent = document.querySelector("#country-picker-current");
const countryPickerDropdown = document.querySelector("#country-picker-dropdown");
const countrySearchInput = document.querySelector("#country-search-input");
const countryPickerList = document.querySelector("#country-picker-list");

const getCountryLabel = (code) => {
    const c = countries[code];
    if (!c) return code.toUpperCase();
    return `${c.flag ? `${c.flag} ` : ""}${c.name}`;
};

const updateCountryPickerCurrent = (code) => {
    if (countryPickerCurrent) {
        countryPickerCurrent.textContent = getCountryLabel(code);
    }
};

const renderCountryPickerList = (query = "") => {
    if (!countryPickerList) return;
    const q = query.trim().toLowerCase();
    const matches = sortedCountryEntries.filter(([code, value]) =>
        !q || value.name.toLowerCase().includes(q) || code.toLowerCase().includes(q)
    );
    countryPickerList.innerHTML = matches.map(([code, value]) => {
        const label = `${value.flag ? `${value.flag} ` : ""}${value.name}`;
        const countText = value.iptvCount && !value.location ? `${value.iptvCount}` : "";
        return `<button type="button" class="country-option${code === selectedCountry ? " selected" : ""}" data-country="${escapeHTML(code)}" role="option" aria-selected="${code === selectedCountry}">
            <span class="country-option-name">${escapeHTML(label)}</span>
            ${countText ? `<span class="country-option-count">${countText}</span>` : ""}
        </button>`;
    }).join("");
};

sortedCountryEntries.forEach(([country, value]) => {
    const label = `${value.flag ? `${value.flag} ` : ""}${value.name}`;
    countryDropdown.insertAdjacentHTML("beforeend", `<option value="${country}" ${country === selectedCountry ? "selected" : ""}>${escapeHTML(label)}</option>`);
});
updateCountryPickerCurrent(selectedCountry);
renderCountryPickerList();

const populateRegionDropdown = (countryCode) => {
    const regionEl = document.querySelector("#region");
    const regionQuickEl = document.querySelector("#region-quick-select");
    const regionBar = document.querySelector("#region-bar");
    const regionLabel = document.querySelector(`#settings [data-translation-id="region"]`);

    const countryMeta = countries[countryCode] || {};
    const regions = countryMeta.regions || {};
    const hasRegions = Object.keys(regions).length > 0;

    const buildRegionOptionsHTML = () => {
        const parts = [];
        if (!countryMeta.nationalBase) {
            parts.push(`<option value="national">${escapeHTML(locale["noRegion"])}</option>`);
        }
        for (const group of Object.keys(regions)) {
            const val = regions[group];
            if (val && typeof val === "object") {
                parts.push(`<optgroup label="${escapeHTML(group)}">${Object.keys(val).map(region => `<option value="${escapeHTML(region)}" ${countryCode === selectedCountry && region === selectedRegion ? "selected" : ""}>${escapeHTML(val[region])}</option>`).join("")}</optgroup>`);
            } else {
                parts.push(`<option value="${escapeHTML(group)}" ${countryCode === selectedCountry && group === selectedRegion ? "selected" : ""}>${escapeHTML(val)}</option>`);
            }
        }
        return parts.join("");
    };

    if (regionQuickEl && regionBar) {
        regionQuickEl.innerHTML = "";
        if (!hasRegions) {
            regionBar.setAttribute("hidden", "");
        } else {
            regionBar.removeAttribute("hidden");
            regionQuickEl.innerHTML = buildRegionOptionsHTML();
            regionQuickEl.value = (countryCode === selectedCountry && selectedRegion && regionQuickEl.querySelector(`option[value="${CSS.escape(selectedRegion)}"]`))
                ? selectedRegion
                : (regionQuickEl.options[0]?.value || "");
        }
    }

    if (!regionEl || regionEl.tagName !== "SELECT") return;
    regionEl.innerHTML = "";
    if (!hasRegions) {
        regionEl.setAttribute("hidden", "");
        if (regionLabel) regionLabel.setAttribute("hidden", "");
        localStorage.removeItem("region");
        return;
    }

    regionEl.removeAttribute("hidden");
    if (regionLabel) regionLabel.removeAttribute("hidden");
    regionEl.innerHTML = buildRegionOptionsHTML();
    if (countryCode === selectedCountry && selectedRegion && regionEl.querySelector(`option[value="${CSS.escape(selectedRegion)}"]`)) {
        regionEl.value = selectedRegion;
    }
};

languageDropdown.addEventListener("change", e => {
    localStorage.setItem("language", e.target.value);
    language = e.target.value in locales ? e.target.value : "en";
    locale = locales[language];
    const prevSelected = languageDropdown.querySelector("[selected]");
    if (prevSelected) prevSelected.removeAttribute("selected");
    languageDropdown.querySelector(`option[value="${e.target.value}"]`).setAttribute("selected", "");
    document.querySelectorAll("[data-translation-id], [data-translation-hide]").forEach(el => {
        if (!el.dataset.translationHide) {
            if (el.dataset.translationTarget) el.setAttribute(el.dataset.translationTarget, locale[el.dataset.translationId])
                else el.innerHTML = locale[el.dataset.translationId];
        } else {
            let languages = el.dataset.translationHide.split(", ");
            if (languages.includes(language)) el.remove();
        };
    });
    const noRegOpt = document.querySelector('#region option[value="national"]');
    if (noRegOpt) noRegOpt.textContent = locale["noRegion"];
    const noRegQuickOpt = document.querySelector('#region-quick-select option[value="national"]');
    if (noRegQuickOpt) noRegQuickOpt.textContent = locale["noRegion"];
    const curSrcEl = document.querySelector(".source-header .current-source");
    if (curSrcEl && currentCategory === 0) curSrcEl.innerText = getMainSourceLabel(selectedCountry);
    updateSelectWidth(languageDropdown);
});
populateRegionDropdown(selectedCountry);
countryDropdown.addEventListener("change", e => {
    const newCountry = e.target.value;
    localStorage.setItem("country", newCountry);
    const prevSelected = countryDropdown.querySelector("[selected]");
    if (prevSelected) prevSelected.removeAttribute("selected");
    countryDropdown.querySelector(`option[value="${newCountry}"]`).setAttribute("selected", "");
    populateRegionDropdown(newCountry);
    updateSelectWidth(document.querySelector("#region"));
    document.querySelector("#save-and-reload").removeAttribute("hidden");
    if (document.querySelector("#region").value) {
        localStorage.setItem("region", document.querySelector("#region").value);
    } else {
        localStorage.removeItem("region");
    }
});
document.querySelectorAll("[data-translation-id], [data-translation-hide]").forEach(el => {
    if (!el.dataset.translationHide) {
        if (el.dataset.translationTarget) el.setAttribute(el.dataset.translationTarget, locale[el.dataset.translationId])
            else el.innerHTML = locale[el.dataset.translationId];
    } else {
        let languages = el.dataset.translationHide.split(", ");
        if (languages.includes(language)) el.remove();
    };
});

const urgentAlerts = document.querySelector("#urgent-alerts");

if (urgentAlerts) {
    urgentAlerts.classList.add("active");
    urgentAlerts.innerHTML = locale["urgentWelcome"];
}

if (zappr.config?.urgentalerts?.host && !zappr.config.urgentalerts.host.includes("zappr.stream")) {
    try {
        fetch(`${zappr.config.urgentalerts.host}/${selectedCountry}`)
            .then(response => { if (response.ok) return response.text(); })
            .then(html => {
                if (html && urgentAlerts) {
                    urgentAlerts.innerHTML = html;
                };
            });
    } catch (err) {
        console.warn(`Couldn't fetch urgent alerts: ${err.stack}`);
    };
};

let currentType = "",
    typingLCN = false,
    multipleChannelSelection = false,
    currentlyPlaying = "",
    currentWatchingLcn = "",
    currentWatchingName = "",
    nowPlayingHideTimer = null,
    target = "";

const player = videojs("tv", {
    playbackRates: [0.25, 0.5, 1, 1.25, 1.5, 2, 4],
    enableSmoothSeeking: true,
    liveui: true,
    retryOnError: true,
    controlBar: {
        skipButtons: {
            backward: 5,
            forward: 5
        },
        progressControl: {
            seekBar: {
                playProgressBar: {
                    timeTooltip: true
                }
            }
        }
    },
    errorDisplay: false,
    html5: {
        vhs: {
            overrideNative: true,
            useBandwidthFromLocalStorage: true
        }
    },
    plugins: {
        qualityMenu: {},
        reloadSourceOnError: {},
        eme: {}
    },
    userActions: {
        click: !window.matchMedia("(max-width: 100vh)").matches,
        doubleClick: !window.matchMedia("(max-width: 100vh)").matches
    }
});

window.zappr.player = player;
window.zappr.videojs = videojs;

player.on("fullscreenchange", () => screen.orientation.lock("landscape-primary").catch(() => {}));
player.on("loadeddata", () => {
    if (player.liveTracker.isLive() && !player.scrubbing() && !player.seeking()) {
        player.liveTracker.seekToLiveEdge();
    };
});

if (window.matchMedia("(max-width: 100vh)").matches) {
    let skippingLastCallTime = 0;
    let skippingClickCount = 0;
    let skippingClickTimer = null;
    let skippingInactivityTimer = null;
    let skippingWasDoubleClicking = false;

    player.on("touchstart", e => {
        skippingClickCount++;

        if (skippingClickTimer) clearTimeout(skippingClickTimer);
        if (skippingInactivityTimer) clearTimeout(skippingInactivityTimer);

        if (skippingClickCount === 2) {
            const now = Date.now();

            if (now - skippingLastCallTime >= 300) {
                skippingLastCallTime = now;
                skippingWasDoubleClicking = true;
                console.log("Double click registered");
                if (e.touches[0].clientX <= window.innerWidth / 3) {
                    document.querySelector(".video-js").dataset.skippingDeactivating = "";
                    document.querySelector(".video-js").dataset.skipping = "backwards";
                    zappr.player.currentTime(zappr.player.currentTime() - 10);
                } else if (e.touches[0].clientX >= (window.innerWidth / 3) * 2) {
                    document.querySelector(".video-js").dataset.skippingDeactivating = "";
                    document.querySelector(".video-js").dataset.skipping = "forwards";
                    zappr.player.currentTime(zappr.player.currentTime() + 10);
                };
            };

            skippingClickCount = 0;

            skippingInactivityTimer = setTimeout(() => {
                if (skippingWasDoubleClicking) {
                    document.querySelector(".video-js").dataset.skippingDeactivating = "true";
                    setTimeout(() => document.querySelector(".video-js").dataset.skipping = "", 1000);
                    skippingWasDoubleClicking = false;
                };
            }, 1500);

        } else {
            skippingClickTimer = setTimeout(() => {
                skippingClickCount = 0;
                
                if (skippingWasDoubleClicking) {
                    document.querySelector(".video-js").dataset.skippingDeactivating = "true";
                    setTimeout(() => document.querySelector(".video-js").dataset.skipping = "", 1000);
                    skippingWasDoubleClicking = false;
                };
            }, 300);
        }
    });
};

// grazie Vite
document.head.appendChild(document.querySelector("#new-player-fix"));

const overlays = document.querySelector("#overlays"),
      nightAdultChannelsStyle = document.querySelector("#night-adult-channels"),
      nowPlayingBadge = document.querySelector("#now-playing-badge"),
      nowPlayingLcnEl = nowPlayingBadge?.querySelector(".now-playing-lcn"),
      nowPlayingLogoEl = nowPlayingBadge?.querySelector(".now-playing-logo"),
      nowPlayingNameEl = nowPlayingBadge?.querySelector(".now-playing-name");

const showNowPlayingBadge = (autoHideMs = 4500) => {
    if (!nowPlayingBadge || !currentWatchingName) return;
    nowPlayingBadge.removeAttribute("hidden");
    nowPlayingBadge.classList.add("visible");
    if (nowPlayingHideTimer) clearTimeout(nowPlayingHideTimer);
    if (autoHideMs > 0 && !player.paused()) {
        nowPlayingHideTimer = setTimeout(() => {
            if (!player.paused()) {
                nowPlayingBadge.classList.remove("visible");
            }
        }, autoHideMs);
    }
};

const updateNowPlayingUI = ({ lcn, name, logo }) => {
    currentWatchingLcn = lcn != null ? String(lcn) : "";
    currentWatchingName = name || "";
    document.title = currentWatchingName ? `${currentWatchingName} · RebornZappr` : "RebornZappr";

    if (nowPlayingBadge && currentWatchingName) {
        if (nowPlayingLcnEl) nowPlayingLcnEl.textContent = currentWatchingLcn;
        if (nowPlayingNameEl) nowPlayingNameEl.textContent = currentWatchingName;
        if (nowPlayingLogoEl) {
            if (logo) {
                nowPlayingLogoEl.src = logo;
                nowPlayingLogoEl.onerror = () => nowPlayingLogoEl.setAttribute("hidden", "");
                nowPlayingLogoEl.removeAttribute("hidden");
            } else {
                nowPlayingLogoEl.setAttribute("hidden", "");
                nowPlayingLogoEl.removeAttribute("src");
            }
        }
        showNowPlayingBadge(5000);
    }

    // Keep list highlight synchronized with current channel
    document.querySelectorAll(".channel.watching").forEach(el => el.classList.remove("watching"));
    document.querySelectorAll(".channel").forEach(el => {
        if (el.dataset.lcn === currentWatchingLcn && el.dataset.name === currentWatchingName) {
            el.classList.add("watching");
        }
    });
};

const clearNowPlayingUI = () => {
    currentWatchingLcn = "";
    currentWatchingName = "";
    document.title = "RebornZappr";
    if (nowPlayingHideTimer) {
        clearTimeout(nowPlayingHideTimer);
        nowPlayingHideTimer = null;
    }
    if (nowPlayingBadge) {
        nowPlayingBadge.classList.remove("visible");
        nowPlayingBadge.setAttribute("hidden", "");
    }
};

player.on("useractive", () => showNowPlayingBadge(4000));
player.on("userinactive", () => {
    if (nowPlayingBadge && !player.paused()) nowPlayingBadge.classList.remove("visible");
});
player.on("pause", () => showNowPlayingBadge(0));
player.on("play", () => showNowPlayingBadge(3500));
if (overlays) {
    overlays.addEventListener("pointermove", () => showNowPlayingBadge(4000));
}

window.zappr.closeModal = () => {
    if (document.querySelector(".modal") != null) {
        document.querySelector(".modal").classList.remove("is-visible");
        document.querySelector(".modal").remove();
    };
};

const createErrorModal = async ({ title, error, info, params, type, isIptvOrg = false }) => {
    let urlParams = new URLSearchParams(params).toString();
    const isiOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const unreportable = (type === "dash" && isiOS) || params.lcn >= 1000 || isIptvOrg;

    const modalHTML = `<div class="modal">
        <div class="modal-content">
            <div class="modal-title">
                <h1>${title}</h1>
                <div class="close" onclick="window.zappr.closeModal()"></div>
            </div>
            <p>${error}</p>
            ${info != undefined ? `
            <div class="technical-info">
                <h3>${locale["errorTechnicalInfo"]}</h3>
                <a onclick="copyInfo()">${locale["errorCopyInfo"]}</a>
            </div>
            <div class="code" onclick="copyInfo()">${info}</div>    
            ` : ""}
            <p id="report-error">${type === "dash" && isiOS
                ? locale["unreportableErrorDASHiOS"]
                : isIptvOrg
                    ? locale["unreportableErrorIPTV"]
                    : params.lcn >= 1000
                        ? locale["unreportableErrorFAST"]
                        : locale["reportError"]}</p>
            ${!unreportable ? `<div class="modal-buttons">
                <a class="button primary" href="https://github.com/Redin00/RebornZappr/issues/new?${urlParams}" target="_blank">
                    ${locale["reportViaGithub"]}
                    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="#fff" d="M5 21q-.825 0-1.412-.587T3 19V5q0-.825.588-1.412T5 3h7v2H5v14h14v-7h2v7q0 .825-.587 1.413T19 21zm4.7-5.3l-1.4-1.4L17.6 5H14V3h7v7h-2V6.4z"></path></svg>
                </a>
                <a class="button secondary" href="mailto:zappr@francescoro.si?subject=${params.title}&body=${
                    encodeURIComponent(`${locale["errorTechnicalInfo"]}: ${params.info}

${locale["errorEmailFooter"]}

`)
                }" target="_blank">
                    ${locale["reportViaEmail"]}
                    <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="#000" d="M5 21q-.825 0-1.412-.587T3 19V5q0-.825.588-1.412T5 3h7v2H5v14h14v-7h2v7q0 .825-.587 1.413T19 21zm4.7-5.3l-1.4-1.4L17.6 5H14V3h7v7h-2V6.4z"></path></svg>
                </a>
            </div>` : ""}
        </div>
    </div>`;

    if (document.querySelector(".modal") === null) {
        overlays.insertAdjacentHTML("beforeend", modalHTML);
    } else {
        document.querySelector(".modal").outerHTML = modalHTML;
    };

    await new Promise(resolve => setTimeout(resolve, 500));

    document.querySelector(".modal").classList.add("is-visible");
};

const createModal = async ({ title, text, buttons, id }) => {
    const modalHTML = `<div class="modal" ${id ? `id="${id}-modal"` : ""}>
        <div class="modal-content">
            <div class="modal-title">
                <h1>${title}</h1>
                <div class="close" onclick="window.zappr.closeModal()"></div>
            </div>
            <p>${text}</p>
            ${buttons ? `<div class="modal-buttons">
                ${buttons.map(button => `<a class="button ${button.type}" href="${button.href}" ${button.newtab ? `target="_blank"` : ""}>${button.text}</a>`).join(" ")}
            </div>` : ""}
        </div>
    </div>`;

    if (document.querySelector(".modal") === null) {
        overlays.insertAdjacentHTML("beforeend", modalHTML);
    } else {
        document.querySelector(".modal").outerHTML = modalHTML;
    };

    await new Promise(resolve => setTimeout(resolve, 1));

    document.querySelector(".modal").classList.add("is-visible");
};
const waitForSelector = (selector) => {
    return new Promise((resolve) => {
        if (document.querySelector(selector)) return resolve(document.querySelector(selector));

        const observer = new MutationObserver(() => {
            if (document.querySelector(selector)) {
                resolve(document.querySelector(selector));
                observer.disconnect();
            }
        });

        observer.observe(document, {
            childList: true,
            subtree: true
        });
    });
};

if (ipLocation !== "xx" && ipLocation != selectedCountry && countries[selectedCountry]?.location) {
    createModal({
        title: locale["warning"],
        text: locale["geoblockMessage"],
        buttons: language === "it" ? [{
            type: "primary",
            href: "https://mullvad.net/it",
            text: `Acquista Mullvad VPN, la nostra VPN consigliata <svg xmlns="http://www.w3.org/2000/svg" width="24" height="24" viewBox="0 0 24 24"><path fill="#fff" d="M5 21q-.825 0-1.412-.587T3 19V5q0-.825.588-1.412T5 3h7v2H5v14h14v-7h2v7q0 .825-.587 1.413T19 21zm4.7-5.3l-1.4-1.4L17.6 5H14V3h7v7h-2V6.4z"></path></svg>`,
            newtab: true
        }] : []
    });
};
if (isFirstVisit) {
    createModal({
        title: locale["welcomeTitle"],
        text: locale["welcomeText"],
        id: "welcome"
    })
};
if (new URLSearchParams(location.search).get("androidtv") != null) {
    document.querySelector("#channels").classList.add("overflow-hidden");
    document.querySelector("#save-and-reload").removeAttribute("hidden");
    document.body.classList.add("androidtv");
    document.querySelector("#tv-style").media = "";

    window.addEventListener("hashchange", e => {
        if (new URL(e.oldURL).hash === "#canPressBack" && new URL(e.newURL).hash === "") {
            if (document.querySelector("#channels-column").style.display != "none") {
                document.querySelector("#settings").classList.toggle("visible");
                document.querySelector("#channels").classList.toggle("tv-settings-open");
                zappr.closeModal();
                if (!document.querySelector("#channels-column").classList.contains("epg-visible")) {
                    document.querySelector("#epg").classList.add("is-hidden");
                };
                document.querySelector("#channels-column").classList.add("overflow-visible");
                if (document.querySelector(":focus") != null) document.querySelector(":focus").blur();
            } else if (document.querySelector("#channels-column").style.display === "none") {
                if (document.querySelector(".channel.watching") != null) {
                    if (document.querySelector(".channel.watching .channel-program")) document.querySelector(".channel.watching .channel-program").focus()
                        else document.querySelector(".channel.watching").focus();
                };
                document.querySelector("#channels-column").style.display = "block";
                document.querySelector("#overlays").classList.remove("full-width");
            };
            window.location.hash = "canPressBack";
        };
    });

    player.on("play", () => {
        document.querySelector("#channels-column").style.display = "none";
        document.querySelector("#overlays").classList.add("full-width");
    });

    document.querySelector("#region").outerHTML = `<div class="region national"><input type="radio" value="national" id="national" name="region"><label for="national">${escapeHTML(locale["noRegion"])}</label></div><div id="region">${document.querySelector("#region").innerHTML}</div>`;
    document.querySelectorAll("#region option").forEach(el => {
        if (el.value === "national") el.remove()
        else el.outerHTML = `<div class="region"><input type="radio" value="${el.value}" id="${el.value}" name="region"><label for="${el.value}">${el.innerText}</label></div>`
    });
    document.querySelectorAll("#region optgroup").forEach(el => {
        el.outerHTML = `<div class="region-group"><span class="region-group-name">${el.label}</span><div class="regions">${el.innerHTML}</div></div>`
    });

    // non ho la più pallida idea del perché la funzione qui sopra generi delle virgole
    // quindi eccone un'altra per rimuoverle 😭
    // https://stackoverflow.com/a/10730777

    const textNodesUnder = (el) => {
        const children = [];
        const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
        while (walker.nextNode()) {
            children.push(walker.currentNode)
        };
        return children;
    };
    textNodesUnder(document.querySelector("#region")).filter(el => el.textContent === ",").forEach(el => el.remove());
};

let hlsProxyAvailablePromise = null;
const isHlsProxyAvailable = () => {
    if (hlsProxyAvailablePromise !== null) return hlsProxyAvailablePromise;
    if (location.protocol === "file:") {
        hlsProxyAvailablePromise = Promise.resolve(false);
        return hlsProxyAvailablePromise;
    }
    hlsProxyAvailablePromise = fetch("/api/hls-proxy", { method: "GET" })
        .then(resp => resp.status !== 404 && resp.status !== 405)
        .catch(() => false);
    return hlsProxyAvailablePromise;
};

const toProxiedHlsUrl = (targetUrl) => `/api/hls-proxy?url=${encodeURIComponent(targetUrl)}`;

const loadStream = async ({ type, url, api = false, name, lcn, logo, fullLogo, radio = false, http = false, feed = false, isIptvOrg = false, drm = null, fallbackType = null, fallbackURL = null, fallbackAPI = false, fallbackCSSFix = null, fallbackLicense = null, fallbackLicenseDetails = null, timeshift = 0, proxyAttempted = false }) => {
    const originalUrl = url;
    if (api) {
        url = `${window["zappr"].config.backend.host[api]}/api?${url}`;
    } else if (type === "hls" && !proxyAttempted && url && !url.startsWith("/api/hls-proxy") && (url.includes("jmp2.uk/") || url.includes("pluto.tv"))) {
        if (await isHlsProxyAvailable()) {
            url = toProxiedHlsUrl(url);
            proxyAttempted = true;
        }
    };

    if (type === "audio" || radio === "true") {
        if (overlays.querySelector("#radio-overlay") === null) {
            overlays.insertAdjacentHTML("beforeend", `<div id="radio-overlay">
                <img src="${fullLogo}">
                <div id="radio-overlay-info">
                    <span id="radio-overlay-playing">${locale["nowPlaying"]}</span>
                    <h1 id="radio-overlay-radio">${name}</h1>
                </div>
            </div>`);
        } else {
            overlays.querySelector("#radio-overlay").outerHTML = `<div id="radio-overlay">
                <img src="${fullLogo}">
                <div id="radio-overlay-info">
                    <span id="radio-overlay-playing">${locale["nowPlaying"]}</span>
                    <h1 id="radio-overlay-radio">${name}</h1>
                </div>
            </div>`;
        };
        overlays.classList.add("radio-overlay");
        if (new URLSearchParams(location.search).get("androidtv") != null) document.querySelector("video").style.display = "none";
        if (document.querySelector("#fullscreen-button-container") === null) {
            const fullscreenButtonContainer = document.createElement("div");
            fullscreenButtonContainer.id = "fullscreen-button-container";
            const fullscreenButton = document.createElement("div");
            fullscreenButton.id = "fullscreen-button";
            fullscreenButtonContainer.insertAdjacentElement("afterbegin", fullscreenButton);
            fullscreenButton.addEventListener("click", () => {
                if (document.fullscreenElement === null) {
                    overlays.requestFullscreen();
                } else {
                    document.exitFullscreen();
                };
            });

            overlays.insertAdjacentElement("beforeend", fullscreenButtonContainer);
        };
        document.querySelector(".vjs-fullscreen-control").style.opacity = "0";
    } else if (overlays.querySelector("#radio-overlay") != null) {
        overlays.classList.remove("radio-overlay");
        if (new URLSearchParams(location.search).get("androidtv") != null) document.querySelector("video").style.display = "block";
        overlays.querySelector("#radio-overlay").remove();
        document.querySelector(".vjs-fullscreen-control").style.opacity = "1";
    };

    window.zappr.closeModal();

    if (timeshift) {
        player.on("loadeddata", () => {
            player.currentTime(player.currentTime() - timeshift * 3600);
            player.off("loadeddata");
        });
    };

    // per disattivare di default i sottotitoli
    // https://github.com/videojs/video.js/issues/8662#issuecomment-2188549956
    player.on("loadedmetadata", function () {
        for (let i = 0; i < player.tech_.textTracks_.length; i++) {
            player.tech_.textTracks_[i].mode = "disabled";
        };
    });

    player.off("error");
    player.on("error", async () => {
        window.zappr.closeModal();
        if (!feed && fallbackType === null) {
            if (player.error().code === 2 && http) {
                createModal({
                    title: locale["httpModalTitle"],
                    text: locale["httpModalText"],
                    buttons: [{
                        type: "primary",
                        href: `/mixed${
                            navigator.userAgent.includes("Firefox") ? "#firefox" :
                                navigator.userAgent.includes("Android") ? "#android" : ""
                        }`,
                        text: locale["enable"],
                        newtab: true
                    },
                    {
                        type: "secondary",
                        href: "javascript:window.zappr.closeModal();",
                        text: locale["cancel"]
                    }]
                });
            } else if (player.error().code === 4) {
                let httpError;

                await fetch(player.src())
                    .then(response => httpError = `${response.status} ${response.statusText}`)
                    .catch(() => {});

                if (!httpError && type === "hls" && !http && !proxyAttempted && !originalUrl.startsWith("/api/hls-proxy") && await isHlsProxyAvailable()) {
                    return loadStream({ type, url: toProxiedHlsUrl(originalUrl), api: false, name, lcn, logo, fullLogo, radio, http, feed, isIptvOrg, drm, fallbackType, fallbackURL, fallbackAPI, fallbackCSSFix, fallbackLicense, fallbackLicenseDetails, timeshift, proxyAttempted: true });
                }

                createErrorModal({
                    title: locale["channelError"],
                    error: `${locale["cantLoad"]} <b>${escapeHTML(name)}</b> <i>(${escapeHTML(originalUrl)})</i> ${locale["formatServerError"]}${httpError ? `: <b>${httpError}</b>` : ` ${locale["unknownSuffix"]}.`}`,
                    type: type,
                    isIptvOrg,
                    params: {
                        template: `error-${language}.yml`,
                        title: `${lcn} - ${name}: ${locale["formatServerErrorTitle"]} (${httpError ? httpError : locale["unknownSuffix"]})`,
                        name: name,
                        lcn: lcn,
                        info: `MEDIA_ERR_SRC_NOT_SUPPORTED: ${httpError ? httpError : `${locale["unknownErrorInfo"]}.`}`
                    }
                });
            } else if (player.error().code === 3) {
                let videojsLog = videojs.log.history().slice(Math.max(videojs.log.history().length - 50, 1)).map(el => el.map(key => typeof key === "object" ? JSON.stringify(key) : key).join(" ")).join("\n");

                createErrorModal({
                    title: locale["channelError"],
                    error: `${locale["cantLoad"]} <b>${escapeHTML(name)}</b> <i>(${escapeHTML(originalUrl)})</i> ${locale["decodingError"]}.`,
                    info: videojsLog,
                    type: type,
                    isIptvOrg,
                    params: {
                        template: `error-${language}.yml`,
                        title: `${lcn} - ${name}: ${locale["decodingErrorTitle"]}`,
                        name: name,
                        lcn: lcn,
                        info: videojsLog
                    }
                });
            } else if (player.error().code === 2) {
                let httpError;

                await fetch(player.src())
                    .then(response => httpError = `${response.status} ${response.statusText}`)
                    .catch(() => {});

                if (!httpError && type === "hls" && !http && !proxyAttempted && !originalUrl.startsWith("/api/hls-proxy") && await isHlsProxyAvailable()) {
                    return loadStream({ type, url: toProxiedHlsUrl(originalUrl), api: false, name, lcn, logo, fullLogo, radio, http, feed, isIptvOrg, drm, fallbackType, fallbackURL, fallbackAPI, fallbackCSSFix, fallbackLicense, fallbackLicenseDetails, timeshift, proxyAttempted: true });
                }

                createErrorModal({
                    title: locale["channelError"],
                    error: `${locale["cantLoad"]} <b>${escapeHTML(name)}</b> <i>(${escapeHTML(originalUrl)})</i> ${locale["serverError"]}${httpError ? `: <b>${httpError}</b>` : ` ${locale["unknownSuffix"]}`}.`,
                    type: type,
                    isIptvOrg,
                    params: {
                        template: `error-${language}.yml`,
                        title: `${lcn} - ${name}: ${locale["serverErrorTitle"]} (${httpError ? httpError : locale["unknownSuffix"]})`,
                        name: name,
                        lcn: lcn,
                        info: `MEDIA_ERR_NETWORK: ${httpError ? httpError : `${locale["unknownErrorInfo"]}.`}`
                    }
                });
            } else if (player.error().code === 1 || (player.error().code === 5 && currentType != "iframe")) {
                let errors = {
                    1: "MEDIA_ERR_ABORTED",
                    2: "MEDIA_ERR_NETWORK",
                    3: "MEDIA_ERR_DECODE",
                    4: "MEDIA_ERR_SRC_NOT_SUPPORTED",
                    5: "MEDIA_ERR_ENCRYPTED"
                };
                let httpStatus;

                await fetch(player.src())
                    .then(response => httpStatus = `${response.status} ${response.statusText}`)
                    .catch(() => {});

                let videojsLog = videojs.log.history().slice(Math.max(videojs.log.history().length - 50, 1)).map(el => el.map(key => typeof key === "object" ? JSON.stringify(key) : key).join(" ")).join("\n");
                
                createErrorModal({
                    title: locale["channelError"],
                    error: `${locale["cantLoad"]} <b>${escapeHTML(name)}</b> <i>(${escapeHTML(url)})</i> ${locale["unknownError"]}.`,
                    info: `${httpStatus ? `HTTP: ${httpStatus} - ` : ""}Video.js (${errors[player.error().code]}): ${videojsLog}`,
                    type: type,
                    isIptvOrg,
                    params: {
                        template: `error-${language}.yml`,
                        title: `${lcn} - ${name}: ${locale["unknownErrorTitle"]}`,
                        name: name,
                        lcn: lcn,
                        info: `${httpStatus ? `HTTP: ${httpStatus} - ` : ""}Video.js (${errors[player.error().code]}): ${videojsLog}`
                    }
                });
            };
        } else if (fallbackType != null && fallbackURL != null) {
            loadChannel({
                type: fallbackType,
                url: fallbackURL,
                name: name,
                lcn: lcn,
                logo: logo,
                api: fallbackAPI,
                license: fallbackLicense,
                licenseDetails: fallbackLicenseDetails
            });
            if (fallbackCSSFix != undefined) {
                if (document.querySelector(`style.cssfix[media=""]`) != null) {
                    document.querySelector(`style.cssfix[media=""]`).media = "not all";
                };
                document.querySelector(`style.cssfix#${fallbackCSSFix}-fix`).media = "";
            };
        };
    });

    document.title = `${name} - Zappr`;
    const img = logo ? document.querySelector(`img[src="${CSS.escape ? logo.replaceAll('"', '\\"') : logo}"]`) : null;
    const canvas = document.querySelector("canvas");

    const generateMetadataImage = () => {
        if (!img || !img.naturalWidth || !img.naturalHeight) return;
        try {
            const ctx = canvas.getContext("2d");
            const canvasSize = canvas.width;
            const aspectRatio = img.width / img.height;
            let drawWidth, drawHeight, offsetX, offsetY;

            if (aspectRatio > 1) {
                drawWidth = canvasSize;
                drawHeight = canvasSize / aspectRatio;
                offsetX = 0;
                offsetY = (canvasSize - drawHeight) / 2;
            } else {
                drawWidth = canvasSize * aspectRatio;
                drawHeight = canvasSize;
                offsetX = (canvasSize - drawWidth) / 2;
                offsetY = 0;
            };

            ctx.clearRect(0, 0, canvas.width, canvas.height);
            ctx.drawImage(img, offsetX, offsetY, drawWidth, drawHeight);
            canvas.toBlob((blob) => {
                if (!blob) return;
                const artworkURL = URL.createObjectURL(blob);

                if ("mediaSession" in navigator) {
                    navigator.mediaSession.metadata = new MediaMetadata({
                        title: `${name} - Zappr`,
                        artist: locale["nowPlaying"],
                        artwork: [{
                            src: artworkURL,
                            sizes: "512x512",
                            type: "image/png"
                        }],
                    });
                }
            });
        } catch {
            // External logos without CORS headers cannot be drawn to canvas
        }
    }

    if (img) {
        img.addEventListener("load", () => generateMetadataImage());
        if (img.complete) generateMetadataImage();
    }

    if (document.querySelector(".modal.is-visible") != null) document.querySelector(".modal").classList.remove("is-visible");

    switch(currentType) {
        case "twitch":
        case "youtube":
        case "iframe":
            if (!["twitch", "youtube", "iframe"].includes(type)) document.querySelector("iframe").remove();
            if (currentType === "iframe" && type != "iframe") {
                document.querySelector("#fullscreen-button-container").remove();
            };
            break;

        case "popup":
            document.querySelector("#reopen-window").remove();
            document.querySelector(".vjs-big-play-button").style.cssText = "";
            window.zappr.popupPlayer.close();
            break;
            
    };

    if (type === "popup") {
        player.reset();
        window.zappr.popupPlayer = window.open(
            url,
            "popupWindow",
            new URLSearchParams({
                left: document.querySelector("#channels-column").offsetWidth,
                top: window.outerHeight - window.innerHeight,
                width: window.innerWidth - document.querySelector("#channels-column").offsetWidth,
                height: window.innerHeight - (window.outerHeight - window.innerHeight)
            }).toString().replaceAll("&", ",")
        );

        if (!window.zappr.popupPlayer) {
            createModal({
                title: locale["popupModalTitle"],
                text: locale["popupModalText"].replace("{name}", escapeHTML(name)),
                buttons: [{
                    type: "primary",
                    href: url,
                    newtab: true,
                    text: locale["openInNewTab"]
                },
                {
                    type: "secondary",
                    href: "javascript:window.zappr.closeModal();",
                    text: locale["close"]
                }]
            });
        };
        window.addEventListener("unload", () => window.zappr.popupPlayer.close());
        document.querySelector("#overlays").insertAdjacentHTML("afterbegin", `<a href="#" id="reopen-window"><svg xmlns="http://www.w3.org/2000/svg" width="2rem" height="2rem" viewBox="0 0 24 24"><path fill="#fff" d="M5 21q-.825 0-1.412-.587T3 19V5q0-.825.588-1.412T5 3h6q.425 0 .713.288T12 4t-.288.713T11 5H5v14h14v-6q0-.425.288-.712T20 12t.713.288T21 13v6q0 .825-.587 1.413T19 21zM19 6.4L10.4 15q-.275.275-.7.275T9 15t-.275-.7t.275-.7L17.6 5H15q-.425 0-.712-.288T14 4t.288-.712T15 3h5q.425 0 .713.288T21 4v5q0 .425-.288.713T20 10t-.712-.288T19 9z"/></svg>${escapeHTML(locale["reopenPlayer"])}</a>`);
        document.querySelector("#reopen-window").addEventListener("click", () => {
            if (window.zappr.popupPlayer.closed) document.querySelector(".channel.watching").click()
            else window.zappr.popupPlayer.focus();
        });
        document.querySelector(".vjs-big-play-button").style.cssText = "display: none !important";

        currentType = "popup";
    } else {
        switch(type) {
            case "hls":
            case "dash":
            case "audio":
                player.src({
                    src: url,
                    type: type === "hls" ? "application/x-mpegURL"
                        : type === "dash" ? "application/dash+xml"
                        : type === "audio" ? "audio/mpeg"
                        : "",
                    keySystems: drm ? drm : {}
                });
                break;

            case "direct":
                player.src(url);
                break;

            case "twitch":
            case "youtube":
            case "iframe":
                if (!["twitch", "youtube", "iframe"].includes(currentType)) player.reset();
                
                let iframe;
                if (document.querySelector("iframe") === null) {
                    iframe = document.createElement("iframe");
                } else {
                    iframe = document.querySelector("iframe");
                };
                
                iframe.allowFullscreen = true;
                iframe.allow = "autoplay *; encrypted-media *;";
                iframe.scrolling = "no";
                if (type === "twitch") {
                    iframe.src = `https://player.twitch.tv/?channel=${url}&parent=${location.hostname}`;
                } else if (type === "youtube") {
                    if (url.startsWith("UC") && url.length > 11) {
                        iframe.src = `https://www.youtube-nocookie.com/embed/live_stream?channel=${url}&autoplay=1&modestbranding=1&rel=0&hl=it-it`;
                    } else {
                        iframe.src = `https://www.youtube-nocookie.com/embed/${url}?autoplay=1&modestbranding=1&rel=0&hl=it-it`;
                    };
                } else if (type === "iframe") {
                    iframe.src = url;
                    if (document.querySelector("#fullscreen-button-container") === null) {
                        const fullscreenButtonContainer = document.createElement("div");
                        fullscreenButtonContainer.id = "fullscreen-button-container";
                        const fullscreenButton = document.createElement("div");
                        fullscreenButton.id = "fullscreen-button";
                        fullscreenButtonContainer.insertAdjacentElement("afterbegin", fullscreenButton);
                        fullscreenButton.addEventListener("click", () => {
                            if (document.fullscreenElement === null) {
                                overlays.requestFullscreen();
                            } else {
                                document.exitFullscreen();
                            };
                        })

                        overlays.insertAdjacentElement("beforeend", fullscreenButtonContainer);
                    };
                };

                if (document.querySelector("iframe") === null) overlays.insertAdjacentElement("afterbegin", iframe);
                break;
        };
        currentType = type;
        player.play();
    };
};

const loadChannel = async ({ type, url, api = false, name, lcn, logo, fullLogo, radio = false, http = false, license = false, licenseDetails = null, feed = false, isIptvOrg = false, fallbackType = null, fallbackURL = null, fallbackAPI = false, fallbackCSSFix = null, fallbackLicense = null, fallbackLicenseDetails = null, timeshift = 0 }) => {
    document.querySelector("#hide-player").media = "not all";
    updateNowPlayingUI({ lcn, name, logo: logo || fullLogo });
    if (url.startsWith("zappr://")) {
        const parameter = url.split("/")[3];
        switch(url.split("/")[2]) {

            case "sky":
                await fetch(`https://apid.sky.it/vdp/v1/getLivestream?id=${parameter}&isMobile=false`)
                    .then(response => response.json())
                    .then(json => {
                        loadStream({
                            type: type,
                            url: json.streaming_url,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "la7-hbbtv":
                await fetch(`https://www.la7.it/appPlayer/liveUrlWithFailPerApp.php?channel=${parameter}&v=${Date.now()}`)
                    .then(response => response.json())
                    .then(json => {
                        loadStream({
                            type: type,
                            url: json.main,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "wim":
                const token = await fetch("https://platform.wim.tv/wimtv-server/oauth/token", {
                    method: "POST",
                    headers: {
                        "Authorization": "Basic d3d3Og==",
                        "Content-Type": "application/x-www-form-urlencoded; charset=UTF-8",
                    },
                    body: "grant_type=client_credentials"
                })
                    .then(response => response.json())
                    .then(json => json.access_token);

                await fetch(`https://platform.wim.tv/wimtv-server/api/public/live/channel/${parameter}/play`, {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${token}`,
                        "Content-Type": "application/json"
                    },
                    body: "{}"
                })
                    .then(response => response.json())
                    .then(json => {
                        loadStream({
                            type: type,
                            url: json.srcs[0].uniqueStreamer,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "wp-yt-iframe":
                await fetch(`https://${parameter}/wp-json/wp/v2/pages/${url.split("/")[4]}`)
                    .then(response => response.json())
                    .then(json => {
                        const iframeSrc = new DOMParser().parseFromString(json.content.rendered, "text/html").querySelector("iframe").src;
                        const videoURL = iframeSrc.replaceAll(new URL(iframeSrc).search, "");
                        const videoId = videoURL.split("/")[4];

                        loadStream({
                            type: type,
                            url: type === "youtube" ? videoId : videoURL.replaceAll("/embed/", "/watch?v="),
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "streamingvideoprovider":
                await fetch(`https://service.webvideocore.net/?l=info&a=xmlClipPath&clip_id=${parameter}`)
                    .then(response => response.text())
                    .then(text => {
                        const xml = new DOMParser().parseFromString(text, "application/xml");

                        loadStream({
                            type: type,
                            url: xml.querySelector("url").textContent,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "persidera":
                await fetch("https://hbbtv.persidera.it/api/channels?action=getChannels&organizationId=15209")
                    .then(response => response.json())
                    .then(json => {
                        loadStream({
                            type: type,
                            url: json.channels.filter(ch => ch.logicalChannel == parameter)[0].urls[0].url,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "rubidia":
                if (url.split("/")[4] === "selector") {
                    await fetch(`https://hbbtv.rubidia.it/API/v3/Frontend/${parameter}/Launcher/${url.split("/")[5]}`)
                        .then(response => response.json())
                        .then(json => {
                            loadStream({
                                type: type,
                                url: json.Data.Buttons.filter(el => el[0].Id == url.split("/")[6])[0][0].Media.HLS,
                                name: name,
                                lcn: lcn,
                                logo: logo
                            });
                        });
                }
                break;

            case "filmon":
                const sessionKey = await fetch("https://www.filmon.com/api/init?app_id=android-native&channelProvider=ipad&app_secret=wis9Ohmu7i")
                    .then(response => response.json())
                    .then(json => json.session_key);

                await fetch(`https://eu-api.filmon.com/api/channel/${parameter}?session_key=${sessionKey}&quality=low`)
                    .then(response => response.json())
                    .then(json => {
                        loadStream({
                            type: type,
                            url: json.streams[0].url,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                        setTimeout(() => {
                            if (document.querySelector(".watching").dataset.url === url) {
                                loadChannel({
                                    type: type,
                                    url: url,
                                    name: name,
                                    lcn: lcn,
                                    logo: logo
                                });
                            };
                        }, ((json.expire_time - DateTime.now().toSeconds()) * 1000) - 3000);
                    });
                break;

            case "acdsolutions":
                window.acdSolutionsPlay = (url) => {
                    loadStream({
                        type: type,
                        url: url,
                        name: name,
                        lcn: lcn,
                        logo: logo
                    });
                };
                const acdSolutionsScript = document.createElement("script");
                acdSolutionsScript.setAttribute("src", `https://catchup.acdsolutions.it/jstag/videoplayerLiveFluid/TV?ch=${parameter}&vID=%27%29%3B%7D%7D%29%7D%3B%20window.acdSolutionsPlay%28videoElement_playerElement.querySelector%28%22source%22%29.src%29%3B%20%7D%20catch%20%7B%7D%3B%20%2F%2F`);
                acdSolutionsScript.setAttribute("async", true);
                acdSolutionsScript.addEventListener("load", () => {
                    acdSolutionsScript.remove();
                    delete window.acdSolutionsPlay;
                });
                document.head.appendChild(acdSolutionsScript);
                break;

            case "wbd":
                const authToken = await fetch("https://public.aurora.enhanced.live/token?realm=it")
                    .then(response => response.json())
                    .then(json => json.data.attributes.token);

                const hlsURL = await fetch("https://public.aurora.enhanced.live/playback/v3/channelPlaybackInfo", {
                    method: "POST",
                    headers: {
                        "Authorization": `Bearer ${authToken}`,
                        "Content-Type": "application/json"
                    },
                    body: JSON.stringify({
                        deviceInfo: {
                            adBlocker: false,
                            drmSupported: false,
                            hdrCapabilities: ["SDR"],
                            hwDecodingCapabilities: [],
                            soundCapabilities: ["STEREO"]
                        },
                        wisteriaProperties: {
                            device: {
                                browser: {
                                    name: "chrome",
                                    version: "38"
                                },
                                type: "mobile"
                            },
                            platform: "mobile"
                        },
                        channelId: parameter
                    })
                })
                    .then(response => response.json())
                    .then(json => json.data.attributes.streaming.filter(stream => stream.type === "hls")[0].url);

                loadStream({
                    type: type,
                    url: hlsURL,
                    name: name,
                    lcn: lcn,
                    logo: logo
                });

        };
    } else if (license) {
        switch(license) {
            
            case "xdevel-wms":
                await fetch("https://play.xdevel.com/was")
                    .then(response => response.json())
                    .then(json => {
                        loadStream({
                            type: type,
                            url: `${url}?wmsAuthSign=${json.was}`,
                            name: name,
                            lcn: lcn,
                            logo: logo
                        });
                    });
                break;

            case "clearkey":
                let params = { url };
                if (licenseDetails) {
                    if (decodeURIComponent(licenseDetails).startsWith(`"`)) {
                        params.kid = decodeURIComponent(licenseDetails).replaceAll(`"`, "").split(":")[0];
                        params.key = decodeURIComponent(licenseDetails).replaceAll(`"`, "").split(":")[1];
                    } else {
                        params.keys = licenseDetails;
                    };
                };
                loadStream({
                    type: "iframe",
                    url: `/clearkey/index.html?${new URLSearchParams(params).toString()}`,
                    name: name,
                    lcn: lcn,
                    logo: logo,
                    fallbackType: fallbackType,
                    fallbackURL: fallbackURL,
                    fallbackAPI: fallbackAPI,
                    fallbackLicense: fallbackLicense,
                    fallbackLicenseDetails: fallbackLicenseDetails
                });
                break;

            case "widevine":
                loadStream({
                    type: type,
                    url: url,
                    name: name,
                    lcn: lcn,
                    logo: logo,
                    fallbackType: fallbackType,
                    fallbackURL: fallbackURL,
                    fallbackAPI: fallbackAPI,
                    fallbackLicense: fallbackLicense,
                    fallbackLicenseDetails: fallbackLicenseDetails,
                    drm: {
                        "com.widevine.alpha": JSON.parse(decodeURIComponent(licenseDetails))
                    }
                });

        };
    } else {
        await loadStream({ type: type, url: url, api: api, name: name, lcn: lcn, logo: logo, fullLogo: fullLogo, radio: radio, http: http, feed: feed, isIptvOrg: isIptvOrg, fallbackType: fallbackType, fallbackURL: fallbackURL, fallbackAPI: fallbackAPI, fallbackCSSFix: fallbackCSSFix, fallbackLicense: fallbackLicense, fallbackLicenseDetails: fallbackLicenseDetails, timeshift: timeshift })
    };
};

const getChannelLogoURL = (logo, optimized) => {
    if (!logo) return DEFAULT_LOGO;
    const config = zappr.config.logos;

    if (logo.startsWith("http://") || logo.startsWith("https://")) return logo
    else {
        if (optimized === false) {
            return `${config.host}/${selectedCountry}/${logo}${logo.endsWith(".svg") ? "" : ".png"}`;
        } else {
            return `${config.host}/${selectedCountry}/${config.optimized ? "optimized/": ""}${logo}${logo.endsWith(".svg") ? "" : (config.optimized ? ".webp" : ".png")}`;
        }
    };
};

const isExternalLogo = (logo) => Boolean(logo && (logo.startsWith("http://") || logo.startsWith("https://")));


const getChannelsListURL = (path) => {
    const config = zappr.config.channels;

    return `${config.host}/${path}.json`;
};

const getEPGURL = (path) => {
    const config = zappr.config.epg;

    return `${config.host}/${path}.json`;
};

const getFASTChannelsURL = (path) => {
    const config = zappr.config.fast;

    return `${config.host}/${path}/channels.json`;
};

const getIPTVChannelsURL = (cc) => {
    const config = zappr.config.channels;

    return `${config.host}/iptv/${cc}.json`;
};

zappr.ratios = {};

const returnErrorMessage = (errorCode) => {
    return ({
        "not-working": locale["disabledNotWorking"],
        "http-ios": locale["disabledHttpIos"],
        "geoblock": locale["disabledGeoblock"]
    })[errorCode];
};

const nativeHLSTest = document.createElement("video");
const supportsNativeHLS = nativeHLSTest.canPlayType("application/vnd.apple.mpegurl") != "";

const generateChannelHTML = (channel) => {
    const isiOS = /iPad|iPhone|iPod/.test(navigator.userAgent);
    const isGeoblocked = ipLocation !== "xx" && ipLocation != selectedCountry;

    const channelIndex = zappr.channels.indexOf(channel);
    if (channel.nativeHLS && supportsNativeHLS) {
        channel.type = "iframe";
        channel.url = `https://href.li/?${channel.nativeHLS.url}`;
        if (navigator.userAgentData && navigator.userAgentData.brands.some(data => data.brand === "Chromium") && channel.nativeHLS.quality) channel.cssfix = `native-hls-${channel.nativeHLS.quality}-iframe`;
    };
    const logoRaw = channel.logo || "";
    const logoURL = getChannelLogoURL(logoRaw);
    const fullLogoURL = getChannelLogoURL(logoRaw, false);
    const logoRatio = (zappr.ratios && logoRaw && zappr.ratios[logoRaw]) || channel.logoRatio || "0.75";
    const crossOriginAttr = logoRaw && !isExternalLogo(logoRaw) ? 'crossorigin="anonymous"' : "";
    const safeName = escapeHTML(channel.name || "");
    const safeLowerName = escapeHTML((channel.name || "").toLowerCase());
    const safeSubtitle = channel.subtitle ? escapeHTML(channel.subtitle) : "";
    const safeCatSep = channel.categorySeparator !== undefined ? escapeHTML(channel.categorySeparator) : "";
    const activeCategoryIdx = categoryIndexes.findLastIndex(category => channelIndex > category);
    const activeCategoryName = activeCategoryIdx > 0 && zappr.channels[categoryIndexes[activeCategoryIdx]] ? escapeHTML(zappr.channels[categoryIndexes[activeCategoryIdx]].categorySeparator) : "";

    const isWatching = currentWatchingName !== "" && String(channel.lcn) === currentWatchingLcn && channel.name === currentWatchingName;
    return `
        ${channel.categorySeparator === undefined
            ? `${channel.hbbtv ? `<div class="hbbtv-container">` : ""}
                <div class="${channel.hbbtvapp ? "hbbtv-app" : ""}${channel.url && channel.url.includes("pluto.tv") ? "pluto-channel" : ""} ${channel.hbbtvmosaic ? "hbbtv-enabler hbbtv-mosaic": "channel"} ${isWatching ? "watching" : ""} ${channel.adult === true ? "adult" : channel.adult === "night" ? "adult at-night" : ""}" data-name="${safeName}" data-lowercase-name="${safeLowerName}" data-logo="${escapeHTML(logoURL)}" data-full-logo="${escapeHTML(fullLogoURL)}" ${channel.iptvOrg ? `data-iptv-org="true"` : ""} ${channel.radio ? `data-radio="${channel.radio}"` : ""} ${channel.type != undefined && (!isGeoblocked || !channel.geoblock) ? `data-type="${escapeHTML(channel.type)}"` : ""} ${channel.type != undefined && typeof channel.geoblock === "object" && channel.geoblock && isGeoblocked ? `data-type="${escapeHTML(channel.geoblock.type)}"` : ""} ${channel.url != undefined && (!isGeoblocked || !channel.geoblock) ? `data-url="${escapeHTML(channel.url)}"` : ""} ${channel.url != undefined && typeof channel.geoblock === "object" && channel.geoblock && isGeoblocked ? `data-url="${escapeHTML(channel.geoblock.url)}"` : ""} data-lcn="${channel.lcn}" ${channel.seek != undefined ? `data-seek="${channel.seek}"` : ""} ${channel.disabled ? `disabled data-disabled="${channel.disabled}" title="${escapeHTML(returnErrorMessage(channel.disabled))}"` : ""} ${!channel.disabled && channel.http && isiOS ? `disabled data-disabled="http-ios"` : ""} ${!channel.disabled && channel.geoblock && isGeoblocked && typeof channel.geoblock === "boolean" ? `disabled data-disabled="geoblock" title="${escapeHTML(returnErrorMessage('geoblock'))}"` : ""} ${channel.api && (!isGeoblocked || !channel.geoblock) ? `data-api="${channel.api}"` : ""} ${typeof channel.geoblock === "object" && channel.geoblock && isGeoblocked && channel.geoblock.api != undefined ? `data-api="${channel.geoblock.api}"` : ""} ${channel.cssfix != undefined && (!isGeoblocked || !channel.geoblock) ? `data-cssfix="${channel.cssfix}"` : ""} ${channel.cssfix === undefined && typeof channel.geoblock === "object" && channel.geoblock.cssfix && isGeoblocked ? `data-cssfix="${channel.geoblock.cssfix}"` : ""} ${channel.http ? `data-http="true"` : ""} ${isGeoblocked && typeof channel.geoblock === "object" && channel.geoblock.license ? `data-license="${channel.geoblock.license}"` : channel.license != undefined ? `data-license="${channel.license}"` : ""} ${isGeoblocked && typeof channel.geoblock === "object" && channel.geoblock.licensedetails ? `data-license-details="${encodeURI(JSON.stringify(channel.geoblock.licensedetails))}"` : channel.licensedetails != undefined ? `data-license-details="${encodeURI(JSON.stringify(channel.licensedetails))}"` : ""} ${channel.feed ? `data-feed="${channel.feed}"` : ""} ${channel.fallback ? `data-fallback-type="${escapeHTML(channel.fallback.type)}" data-fallback-url="${escapeHTML(channel.fallback.url)}"` : ""} ${channel.fallback && channel.fallback.api ? `data-fallback-api="${channel.fallback.api}"` : ""} ${channel.fallback && channel.fallback.cssfix ? `data-fallback-cssfix="${channel.fallback.cssfix}"` : ""} ${channel.fallback && channel.fallback.license ? `data-fallback-license="${channel.fallback.license}"` : ""} ${channel.fallback && channel.fallback.licensedetails ? `data-fallback-license-details="${encodeURI(JSON.stringify(channel.fallback.licensedetails))}"` : ""} ${channel.epg ? `data-epg-source="${escapeHTML(channel.epg.source)}" data-epg-id="${escapeHTML(channel.epg.id)}"` : ""} ${channel.manualRestart ? `data-manual-restart-source="${channel.manualRestart.source}" data-manual-restart-id="${channel.manualRestart.id}"` : ""} ${channel.timeshift ? `data-timeshift="${channel.timeshift}"` : ""} ${activeCategoryName ? `data-category="${activeCategoryName}"` : ""}>
                    <div class="channel-info">
                        <div class="lcn">${channel.lcn}</div>
                        <img class="logo${isExternalLogo(logoRaw) ? " fast-logo" : ""}${logoRaw.includes("tvpnlogopeu.samsungcloud.tv") ? " samsung-logo" : ""}" src="${escapeHTML(logoURL)}" ${crossOriginAttr} loading="lazy" onerror="this.onerror=null;this.src='${DEFAULT_LOGO}';" style="--ratio: ${logoRatio};">
                        <div class="channel-title-subtitle">
                            <div class="channel-name">${safeName}</div>
                            ${safeSubtitle ? `<div class="channel-subtitle">${safeSubtitle}</div>` : ""}
                            ${channel.hbbtvmosaic ? `<div class="channel-subtitle">${locale["hbbtvMosaic"]}</div>` : ""}
                            ${channel.feed && !safeSubtitle ? `<div class="channel-subtitle">${locale["not247"]}</div>` : ""}
                            ${channel.epg ? `<div class="channel-program" title="${locale["viewFullEPG"]}"></div>` : ""}
                        </div>
                        ${channel.hd ? `<div class="hd"></div>` : ""}
                        ${channel.uhd ? `<div class="uhd"></div>` : ""}
                        ${channel.type === "audio" || channel.radio ? `<div class="radio"></div>` : ""}
                        ${channel.ondemand ? `<div class="ondemand"></div>` : ""}
                        ${channel.type === "popup" ? `<div class="external"></div>` : ""}
                        ${channel.adult === true ? `<div class="adult-marker"></div>`
                            : channel.adult === "night" ? `<div class="adult-marker at-night"></div>` : ""}
                    </div>
                    ${channel.hbbtvmosaic ? `<div class="hbbtv-enabler-arrow">&gt;</div>` : ""}
                    ${channel.epg ? `
                        <div class="channel-program-progress" title="${locale["viewFullEPG"]}"></div>
                        <div class="channel-program-progress-background" title="${locale["viewFullEPG"]}"></div>
                        <div class="channel-program-times" title="${locale["viewFullEPG"]}">
                            <div class="channel-program-start-time"></div>
                            <div class="channel-program-end-time"></div>
                        </div>
                    ` : ""}
                </div>

                ${channel.hbbtv && !channel.hbbtvmosaic ? `<div class="hbbtv-enabler">
                    <div class="hbbtv-enabler-arrow">&gt;</div>
                    <div class="hbbtv-enabler-text">${locale["viewHbbTVChannels"]}</div>
                </div>` : ""}
                ${channel.hbbtv ? `<div class="hbbtv-channels">
                    ${channel.hbbtv.map(subchannel => {
                        const subLogoRaw = subchannel.logo || "";
                        const subLogoURL = getChannelLogoURL(subLogoRaw);
                        const subFullLogoURL = getChannelLogoURL(subLogoRaw, false);
                        const subLogoRatio = (zappr.ratios && subLogoRaw && zappr.ratios[subLogoRaw]) || subchannel.logoRatio || "0.75";
                        const subCrossOrigin = subLogoRaw && !isExternalLogo(subLogoRaw) ? 'crossorigin="anonymous"' : "";
                        return subchannel.categorySeparator === undefined
                            ? `<div class="channel ${subchannel.hbbtvapp ? "hbbtv-app" : ""} ${subchannel.adult === true ? "adult" : subchannel.adult === "night" ? "adult at-night" : ""}" data-name="${escapeHTML(subchannel.name || "")}" data-lowercase-name="${escapeHTML((subchannel.name || "").toLowerCase())}" data-logo="${escapeHTML(subLogoURL)}" data-full-logo="${escapeHTML(subFullLogoURL)}" ${subchannel.radio ? `data-radio="${subchannel.radio}"` : ""} ${subchannel.type != undefined ? `data-type="${escapeHTML(subchannel.type)}"` : ""} ${subchannel.url != undefined ? `data-url="${escapeHTML(subchannel.url)}"` : ""} data-lcn="${channel.lcn}.${subchannel.sublcn}" ${subchannel.seek ? `data-seek="${subchannel.seek}"` : ""} ${subchannel.disabled ? `disabled data-disabled="${subchannel.disabled}"` : ""} ${!subchannel.disabled && subchannel.http && isiOS ? `disabled data-disabled="http-ios"` : ""} ${!subchannel.disabled && subchannel.geoblock && isGeoblocked && typeof subchannel.geoblock === "boolean" ? `disabled data-disabled="geoblock" title="${escapeHTML(returnErrorMessage('geoblock'))}"` : ""} ${subchannel.api && (!isGeoblocked || !subchannel.geoblock) ? `data-api="${subchannel.api}"` : ""} ${typeof subchannel.geoblock === "object" && subchannel.geoblock && isGeoblocked && subchannel.geoblock.api != undefined ? `data-api="${subchannel.geoblock.api}"` : ""} ${subchannel.cssfix != undefined && (!isGeoblocked || !subchannel.geoblock) ? `data-cssfix="${subchannel.cssfix}"` : ""} ${subchannel.cssfix === undefined && typeof subchannel.geoblock === "object" && subchannel.geoblock.cssfix && isGeoblocked ? `data-cssfix="${subchannel.geoblock.cssfix}"` : ""} ${subchannel.http ? `data-http="true"` : ""} ${isGeoblocked && typeof subchannel.geoblock === "object" && subchannel.geoblock.license ? `data-license="${subchannel.geoblock.license}"` : subchannel.license != undefined ? `data-license="${subchannel.license}"` : ""} ${isGeoblocked && typeof subchannel.geoblock === "object" && subchannel.geoblock.licensedetails ? `data-license-details="${encodeURI(JSON.stringify(subchannel.geoblock.licensedetails))}"` : subchannel.licensedetails != undefined ? `data-license-details="${encodeURI(JSON.stringify(subchannel.licensedetails))}"` : ""} ${subchannel.feed ? `data-feed="${subchannel.feed}"` : ""} ${subchannel.fallback ? `data-fallback-type="${escapeHTML(subchannel.fallback.type)}" data-fallback-url="${escapeHTML(subchannel.fallback.url)}"` : ""} ${subchannel.fallback && subchannel.fallback.api ? `data-fallback-api="${subchannel.fallback.api}"` : ""} ${subchannel.fallback && subchannel.fallback.cssfix ? `data-fallback-cssfix="${subchannel.fallback.cssfix}"` : ""} ${subchannel.fallback && subchannel.fallback.license ? `data-fallback-license="${subchannel.fallback.license}"` : ""} ${subchannel.fallback && subchannel.fallback.licensedetails ? `data-fallback-license-details="${encodeURI(JSON.stringify(subchannel.fallback.licensedetails))}"` : ""} ${subchannel.epg ? `data-epg-source="${escapeHTML(subchannel.epg.source)}" data-epg-id="${escapeHTML(subchannel.epg.id)}"` : ""}>
                                <div class="channel-info">
                                    <div class="lcn">${channel.lcn}.${subchannel.sublcn}</div>
                                    <img class="logo" src="${escapeHTML(subLogoURL)}" data-full="${escapeHTML(subFullLogoURL)}" ${subCrossOrigin} loading="lazy" onerror="this.onerror=null;this.src='${DEFAULT_LOGO}';" style="--ratio: ${subLogoRatio};">
                                    <div class="channel-title-subtitle">
                                        <div class="channel-name">${escapeHTML(subchannel.name || "")}</div>
                                        ${subchannel.subtitle != null ? `<div class="channel-subtitle">${escapeHTML(subchannel.subtitle)}</div>` : ""}
                                        ${subchannel.feed && !subchannel.subtitle ? `<div class="channel-subtitle">${locale["not247"]}</div>` : ""}
                                        ${subchannel.epg ? `<div class="channel-program" title="${locale["viewFullEPG"]}"></div>` : ""}
                                    </div>
                                    ${subchannel.hd ? `<div class="hd"></div>` : ""}
                                    ${subchannel.uhd ? `<div class="uhd"></div>` : ""}
                                    ${subchannel.type === "audio" || subchannel.radio ? `<div class="radio"></div>` : ""}
                                    ${subchannel.ondemand ? `<div class="ondemand"></div>` : ""}
                                    ${subchannel.type === "popup" ? `<div class="external"></div>` : ""}
                                    ${subchannel.adult === true ? `<div class="adult-marker"></div>`
                                        : subchannel.adult === "night" ? `<div class="adult-marker at-night"></div>` : ""}
                                </div>
                                ${subchannel.epg ? `
                                    <div class="channel-program-progress" title="${locale["viewFullEPG"]}"></div>
                                    <div class="channel-program-progress-background" title="${locale["viewFullEPG"]}"></div>
                                    <div class="channel-program-times" title="${locale["viewFullEPG"]}">
                                        <div class="channel-program-start-time"></div>
                                        <div class="channel-program-end-time"></div>
                                    </div>
                                ` : ""}
                            </div>`
                            : `<div class="category">${escapeHTML(subchannel.categorySeparator)}</div>`;
                    }).join("")}
                </div>` : ""}
            ${channel.hbbtv ? `</div>` : ""}`
            : `<h1 id="${escapeHTML(channel.id || "")}" class="channel-category">${safeCatSep}</h1>`
        }
    `;
};

const generateChannelElementHeight = (ratio, epg, mosaic, categorySeparator, hasSubtitle = false) => {
    let documentFontSize = parseFloat(getComputedStyle(document.documentElement).fontSize);
    if (categorySeparator) return 5.5 * documentFontSize;

    let logoHeight = ratio * 80;
    if (logoHeight > 5 * documentFontSize) logoHeight = 5 * documentFontSize;
    
    if (mosaic) {
        if (logoHeight < 2.65 * documentFontSize) logoHeight = 2.65 * documentFontSize;
        return (4 * documentFontSize) + logoHeight + 1;
    };

    if (epg) {
        if (logoHeight < 2.75 * documentFontSize) logoHeight = 3.75 * documentFontSize;
        return (3 * documentFontSize) + logoHeight + 1;
    } else {
        const minHeight = hasSubtitle ? 2.75 * documentFontSize : 2.5 * documentFontSize;
        if (logoHeight < minHeight) logoHeight = minHeight;
        return (2 * documentFontSize) + logoHeight + 1;
    };
};

const computeChannelHeights = (channelsList) => channelsList.map(channel => {
    let ratio;
    if (channel.logo && zappr.ratios && zappr.ratios[channel.logo]) ratio = zappr.ratios[channel.logo];
    else if (channel.logoRatio) ratio = channel.logoRatio;
    else if (channel.logo && channel.logo.includes("tvpnlogopeu.samsungcloud.tv")) ratio = 1;
    else ratio = 0.5;
    return generateChannelElementHeight(ratio, channel.epg, channel.hbbtvmosaic, channel.categorySeparator, Boolean(channel.subtitle));
});

let fastChannelsPresent = false;
let categoryIndexes = [-1];
let lastSource;
let currentCategory = 0;

const fetchCountryData = async (countryCode, regionCode) => {
    const countryMeta = countries[countryCode] || {};
    window.zappr.nationalChannels = [];
    window.zappr.regionalChannels = [];
    window.zappr.channels = [];
    fastChannelsPresent = false;

    if (countryMeta.location) {
        zappr.ratios = await fetch(`${zappr.config.logos.host}/${countryCode}/_ratios.json`)
            .then(response => response.ok ? response.json() : {})
            .catch(() => ({}));

        await fetch(getChannelsListURL(`${countryMeta.location}/national`))
            .then(response => response.json())
            .then(nationalChannels => {
                window.zappr.nationalChannels = nationalChannels.channels || [];
            })
            .catch(err => {
                console.warn(`Could not load national channels: ${err}`);
                window.zappr.nationalChannels = [];
            });

        if (regionCode && regionCode !== "national") {
            await fetch(getChannelsListURL(`${countryMeta.location}/regional/${regionCode}`))
                .then(response => response.json())
                .then(json => {
                    window.zappr.regionalChannels = json.channels || [];
                    window.zappr.channels = (window.zappr.nationalChannels || []).concat(window.zappr.regionalChannels);
                    window.zappr.channels.sort((a, b) => a.lcn - b.lcn);
                })
                .catch(err => {
                    console.warn(`Could not load regional channels: ${err}`);
                    window.zappr.channels = window.zappr.nationalChannels || [];
                });
        } else {
            window.zappr.channels = window.zappr.nationalChannels || [];
        }

        if (countryMeta.hasFast) {
            await fetch(getFASTChannelsURL(countryCode))
                .then(response => response.json())
                .then(async fastChannels => {
                    if (ipLocation != countryCode) {
                        fastChannels.channels = fastChannels.channels.filter(el => (el.url && !el.url.includes("pluto.tv") || (el.id && el.id != "plutotv")));
                    };
                    window.zappr.channels = window.zappr.channels.concat(fastChannels.channels);
                    fastChannelsPresent = true;
                })
                .catch(e => {
                    console.warn(`Can't find FAST channels: ${e.stack}`);
                });
        }
    } else {
        zappr.ratios = {};
    }

const canonicalChannelKey = (name) => {
    if (!name) return "";
    return name
        .toLowerCase()
        .replace(/\s+(?:fhd|hd|sd|uhd|4k|hq|hevc|h\.?265|2160p|1080p|1080i|720p|576p|480p|360p)\s*$/i, "")
        .replace(/[^a-z0-9]/g, "");
};

const isSamsungChannel = (ch) => {
    const url = (ch.url || "").toLowerCase();
    const logo = (ch.logo || "").toLowerCase();
    const subtitle = (ch.subtitle || "").toLowerCase();
    return url.includes("jmp2.uk/stvp-") || url.includes("jmp2.uk/sam-") || logo.includes("samsungcloud.tv") || url.includes("samsungtvplus") || subtitle.startsWith("samsung tv");
};

const isPlutoChannel = (ch) => {
    const url = (ch.url || "").toLowerCase();
    const logo = (ch.logo || "").toLowerCase();
    const subtitle = (ch.subtitle || "").toLowerCase();
    return url.includes("jmp2.uk/plu-") || url.includes("pluto.tv") || logo.includes("images.pluto.tv") || subtitle.startsWith("pluto tv");
};

const isPlexChannel = (ch) => {
    const url = (ch.url || "").toLowerCase();
    const logo = (ch.logo || "").toLowerCase();
    const subtitle = (ch.subtitle || "").toLowerCase();
    return url.includes("plex.tv") || logo.includes("plex.tv") || subtitle.startsWith("plex");
};

const getMainSourceLabel = (countryCode = selectedCountry) => {
    const meta = countries[countryCode];
    if (meta && meta.location) return locale["mainSource"];
    return meta ? meta.name : locale["mainSource"];
};

    if (countryMeta.hasIptv) {
        await fetch(getIPTVChannelsURL(countryCode))
            .then(response => response.ok ? response.json() : null)
            .then(iptvData => {
                if (!iptvData || !Array.isArray(iptvData.channels) || iptvData.channels.length === 0) return;

                const hasExistingSamsung = window.zappr.channels.some(ch => ch.categorySeparator === "Samsung TV Plus");
                const hasExistingPluto = window.zappr.channels.some(ch => ch.categorySeparator === "Pluto TV");
                const hasExistingPlex = window.zappr.channels.some(ch => ch.categorySeparator === "Plex");
                const samsungChannels = [];
                const plutoChannels = [];
                const plexChannels = [];
                const regularChannels = [];

                for (const ch of iptvData.channels) {
                    const entry = { ...ch, iptvOrg: true };
                    if (isSamsungChannel(entry)) samsungChannels.push(entry);
                    else if (isPlutoChannel(entry)) plutoChannels.push(entry);
                    else if (isPlexChannel(entry)) plexChannels.push(entry);
                    else regularChannels.push(entry);
                }

                if (window.zappr.channels.length > 0) {
                    const existingKeys = new Set(
                        window.zappr.channels
                            .filter(ch => !ch.categorySeparator && ch.name)
                            .map(ch => canonicalChannelKey(ch.name))
                            .filter(Boolean)
                    );
                    const dedupedRegular = regularChannels.filter(ch => {
                        const key = canonicalChannelKey(ch.name);
                        return !key || !existingKeys.has(key);
                    });

                    const maxNonFastLcn = window.zappr.channels.reduce(
                        (max, ch) => (typeof ch.lcn === "number" && ch.lcn < 4000 && ch.lcn > max ? ch.lcn : max),
                        900
                    );
                    let nextRegLcn = maxNonFastLcn + 1;
                    const maxFastLcn = window.zappr.channels.reduce(
                        (max, ch) => (typeof ch.lcn === "number" && ch.lcn > max ? ch.lcn : max),
                        4999
                    );
                    let nextFastLcn = Math.max(5001, maxFastLcn + 1);

                    if (dedupedRegular.length > 0) {
                        window.zappr.channels.push({ categorySeparator: locale["iptvOrgSource"], id: "iptv-org" });
                        window.zappr.channels = window.zappr.channels.concat(
                            dedupedRegular.map(ch => ({ ...ch, lcn: nextRegLcn++ }))
                        );
                    }
                    if (!hasExistingSamsung && samsungChannels.length > 0) {
                        window.zappr.channels.push({ categorySeparator: "Samsung TV Plus", id: "samsung-tv-plus" });
                        window.zappr.channels = window.zappr.channels.concat(
                            samsungChannels.map(ch => ({ ...ch, lcn: nextFastLcn++ }))
                        );
                    }
                    if (!hasExistingPluto && plutoChannels.length > 0) {
                        window.zappr.channels.push({ categorySeparator: "Pluto TV", id: "pluto-tv" });
                        window.zappr.channels = window.zappr.channels.concat(
                            plutoChannels.map(ch => ({ ...ch, lcn: nextFastLcn++ }))
                        );
                    }
                    if (!hasExistingPlex && plexChannels.length > 0) {
                        window.zappr.channels.push({ categorySeparator: "Plex", id: "plex" });
                        window.zappr.channels = window.zappr.channels.concat(
                            plexChannels.map(ch => ({ ...ch, lcn: nextFastLcn++ }))
                        );
                    }
                    fastChannelsPresent = true;
                } else {
                    window.zappr.channels = regularChannels;
                    if (samsungChannels.length > 0) {
                        window.zappr.channels.push({ categorySeparator: "Samsung TV Plus", id: "samsung-tv-plus" });
                        window.zappr.channels = window.zappr.channels.concat(samsungChannels);
                        fastChannelsPresent = true;
                    }
                    if (plutoChannels.length > 0) {
                        window.zappr.channels.push({ categorySeparator: "Pluto TV", id: "pluto-tv" });
                        window.zappr.channels = window.zappr.channels.concat(plutoChannels);
                        fastChannelsPresent = true;
                    }
                    if (plexChannels.length > 0) {
                        window.zappr.channels.push({ categorySeparator: "Plex", id: "plex" });
                        window.zappr.channels = window.zappr.channels.concat(plexChannels);
                        fastChannelsPresent = true;
                    }
                }
            })
            .catch(err => {
                console.warn(`Could not load iptv-org channels for ${countryCode}: ${err}`);
            });
    }

    categoryIndexes = [-1].concat(zappr.channels.filter(el => el.categorySeparator).map(category => zappr.channels.indexOf(category)));
    lastSource = undefined;
    currentCategory = 0;

    const sourceHeader = document.querySelector(".source-header");
    if (sourceHeader) {
        if (categoryIndexes.length > 1) {
            sourceHeader.removeAttribute("hidden");
            sourceHeader.classList.add("first-source");
            sourceHeader.classList.remove("last-source");
            const curSrcEl = sourceHeader.querySelector(".current-source");
            if (curSrcEl) curSrcEl.innerText = getMainSourceLabel(countryCode);
        } else {
            sourceHeader.setAttribute("hidden", "");
        }
    }

    const countEl = document.querySelector("#country-channel-count");
    if (countEl) {
        const playableCount = zappr.channels.filter(ch => ch.categorySeparator === undefined).length;
        countEl.textContent = playableCount;
    }
};

if (new URLSearchParams(location.search).get("androidtv") != null && localStorage.getItem("region") === "national") {
    const natRadio = document.querySelector(`input[value="national"]`);
    if (natRadio) natRadio.checked = true;
}
if (localStorage.getItem("region") != null && localStorage.getItem("region") != "national") {
    if (new URLSearchParams(location.search).get("androidtv") === null) {
        const regionSelect = document.querySelector("#region");
        if (regionSelect) regionSelect.value = localStorage.getItem("region");
        const regionQuickSelect = document.querySelector("#region-quick-select");
        if (regionQuickSelect) regionQuickSelect.value = localStorage.getItem("region");
    } else {
        const regRadio = document.querySelector(`input[value="${localStorage.getItem("region")}"]`);
        if (regRadio) regRadio.checked = true;
    }
}

await fetchCountryData(selectedCountry, localStorage.getItem("region"));
const channelElementHeights = computeChannelHeights(zappr.channels);

const updateHbbTVChannelsHeight = () => {
    document.querySelectorAll(".hbbtv-channels").forEach(el => {
        el.style.cssText = `--scroll-height: ${el.scrollHeight}px;`;
    });
};
const channelOnClick = async (e) => {
    updateHbbTVChannelsHeight();
    let el = e.target;
    if (el.closest(".hbbtv-mosaic")) el = el.closest(".hbbtv-mosaic");

    if (el.classList.contains("hbbtv-enabler")) {
        el.classList.toggle("clicked");
        let channelLCN;
        let newHeight = el.scrollHeight;
        if (el.classList.contains("hbbtv-mosaic")) channelLCN = parseInt(el.dataset.lcn)
        else {
            channelLCN = parseInt(el.previousElementSibling.dataset.lcn);
            newHeight += el.previousElementSibling.scrollHeight;
        };

        let channelIndex = zappr.channels.indexOf(zappr.channels.filter(el => el.lcn === channelLCN)[0]);
        if (el.classList.contains("clicked")) newHeight += parseFloat(getComputedStyle(el.nextElementSibling).getPropertyValue("--scroll-height"));
        virtualList.itemHeights[channelIndex] = newHeight;
        virtualList.itemOffsets = virtualList.itemOffsets.map((offset, index) => index > channelIndex ? offset + newHeight : offset);
        virtualList.initializeOffsets();
    } else if ((!["channel-program", "channel-program-progress", "channel-program-progress-background", "channel-program-times"].includes(e.target.className) && e.target.nodeName != "B") && el.dataset.disabled === undefined) {
        if (el.closest(".channel").contains(el)) el = el.closest(".channel");
        if (el.dataset.disabled) {
            alert(returnErrorMessage(el.dataset.disabled));
            return;
        };
        currentlyPlaying = el;

        if (document.querySelector(".watching") != null) {
            document.querySelector(".watching").classList.remove("watching");
        };
        if (document.querySelector(".watching-hbbtv") != null) {
            document.querySelector(".watching-hbbtv").classList.remove("watching-hbbtv");
        };
        el.classList.add("watching");

        if (document.querySelector(`style.cssfix[media=""]`) != null) {
            document.querySelector(`style.cssfix[media=""]`).media = "not all";
        };

        if (el.dataset.cssfix != undefined) {
            document.querySelector(`style.cssfix#${el.dataset.cssfix}-fix`).media = "";
        };

        if (el.classList.contains("hbbtv-app")) {
            overlays.classList.add("hbbtv-app");
        } else if (overlays.classList.contains("hbbtv-app") && !el.classList.contains("hbbtv-app")) {
            overlays.classList.remove("hbbtv-app");
        };
        if (el.classList.contains("pluto-channel")) {
            overlays.classList.add("pluto-channel");
        } else if (overlays.classList.contains("pluto-channel") && !el.classList.contains("pluto-channel")) {
            overlays.classList.remove("pluto-channel");
        };

        if (el.dataset.lcn.includes(".")) {
            const hbbtvContainer = el.closest(".hbbtv-container");
            if (hbbtvContainer) {
                hbbtvContainer.querySelector(".channel").classList.add("watching-hbbtv");
                const enabler = hbbtvContainer.querySelector(".hbbtv-enabler");
                if (enabler && !enabler.classList.contains("clicked")) {
                    enabler.classList.add("clicked");
                }
            }
        };
        
        if (el.classList.contains("adult")) {
            if (!el.classList.contains("at-night") && window.sessionStorage.getItem("adultChannelConfirmation") != "true") {
                adultChannelConfirmation();
                return;
            } else if (el.classList.contains("at-night") && (new Date().getHours() >= 23 || new Date().getHours() < 7) && window.sessionStorage.getItem("nightAdultChannelConfirmation") != "true") {
                adultChannelConfirmation(true);
                return;
            };
        };
        await loadChannel({
            type: el.dataset.type,
            url: el.dataset.url,
            api: el.dataset.api,
            name: el.dataset.name,
            lcn: el.dataset.lcn,
            logo: el.dataset.logo,
            fullLogo: el.dataset.fullLogo,
            radio: el.dataset.radio,
            http: el.dataset.http,
            license: el.dataset.license,
            licenseDetails: el.dataset.licenseDetails,
            feed: el.dataset.feed,
            isIptvOrg: el.dataset.iptvOrg === "true",
            fallbackType: el.dataset.fallbackType,
            fallbackURL: el.dataset.fallbackUrl,
            fallbackAPI: el.dataset.fallbackApi,
            fallbackCSSFix: el.dataset.fallbackCssfix,
            fallbackLicense: el.dataset.fallbackLicense,
            fallbackLicenseDetails: el.dataset.fallbackLicenseDetails,
            timeshift: el.dataset.timeshift
        });
    } else if ((["channel-program", "channel-program-progress", "channel-program-progress-background", "channel-program-times"].includes(e.target.className) || e.target.nodeName === "B")) {
        if (!el.classList.contains("channel")) el = el.closest(".channel");
        document.querySelector("#epg-channel").innerText = el.dataset.name;
        document.querySelector("#channels-column").classList.add("epg-visible");
        document.querySelectorAll(".epg-items").forEach(el => el.remove());
        document.querySelector("#channels-column").classList.remove("overflow-visible");
        document.querySelector("#epg").classList.remove("is-hidden");
        document.querySelector("#epg").classList.remove("long-channel-name");
        document.querySelector("#epg").dataset.epgSource = el.dataset.epgSource;
        document.querySelector("#epg").dataset.epgId = el.dataset.epgId;
        const epgByDays = window.zappr.epg[el.dataset.epgSource][el.dataset.epgId].reduce((accumulator, entry) => {
            const startDate = entry.startTime.iso.split("T")[0];
            const endDate = entry.endTime.iso.split("T")[0];
            if (!accumulator[startDate]) accumulator[startDate] = [];
            accumulator[startDate].push(entry);
            if (!accumulator[endDate]) accumulator[endDate] = [];
            accumulator[endDate].push(entry);
            return accumulator;
        }, {});
        Object.keys(epgByDays).forEach(day => {
            epgByDays[day] = [...new Set(epgByDays[day])];
            if (Object.keys(epgByDays).length > 1 && epgByDays[day].length <= 1) delete epgByDays[day];
        });
        if (Object.keys(epgByDays).length > 1) document.querySelector("#epg-date").className = "first-day"
            else document.querySelector("#epg-date").className = "first-day last-day";
        for (const day in epgByDays) {
            document.querySelector("#epg").insertAdjacentHTML("beforeend", `<div class="epg-items" data-date="${day}">
                ${epgByDays[day].map(entry => {
                    const now = Date.now();
                    const expandable = entry.image && entry.description && entry.description.length > 75 ? true :
                        !entry.image && entry.description && entry.description.length > 145 ? true : false;

                    return `<div class="epg-item-container${expandable ? " expandable" : ""}${entry.startTime.unix <= now && entry.endTime.unix >= now ? " on-air" : ""}${!entry.image ? " no-image" : ""}" ${entry.image ? `style="background-image: url('${entry.image}');"` : ""} data-start-time="${entry.startTime.unix}">
                        <div class="epg-item">
                            ${entry.image ? `<img src="${entry.image}" class="epg-image" onerror="this.parentElement.parentElement.classList.add('no-image'); this.remove();">` : ""}
                            <div class="epg-info">
                                <span class="epg-start-time">${DateTime.fromMillis(entry.startTime.unix).toFormat("HH:mm")}</span>
                                <h1 class="epg-name">${entry.name}${entry.season ? ` <b>S${entry.season}</b>` : " "}${entry.episode ? `<b>E${entry.episode}</b>` : ""}${entry.rating && entry.rating.label != "6+" ? `<span class="epg-rating" style="background-color: ${entry.rating.background}; color: ${entry.rating.text};">${entry.rating.label}</span>` : ""}</h1>
                                ${entry.subtitle ? `<h3 class="epg-subtitle">${entry.subtitle}</h3>` : ""}
                                ${entry.description ? `<div class="epg-description">
                                    <p>${entry.description}</p>
                                </div>` : ""}
                                <div class="epg-buttons">${entry.link ? `<a class="epg-watch" href="${entry.link}"><img src="${new URL("/assets/icons/play.svg", import.meta.url)}">${escapeHTML(locale["watch"])}</a>` : ""}</div>
                            </div>
                        </div>
                    </div>`
                }).join("")}
            </div>`);
        };
        updateRestartablePrograms(true);
        const onAirEl = document.querySelector(".epg-item-container.on-air");
        const activeDayEl = onAirEl ? onAirEl.closest(".epg-items") : document.querySelector(".epg-items");
        if (activeDayEl) {
            if (onAirEl) activeDayEl.classList.add("has-on-air");
            activeDayEl.classList.add("active");
            activeDayEl.animate({ left: "0" }, { duration: 0, fill: "forwards", easing: "ease" });
            (onAirEl || activeDayEl.querySelector(".epg-item-container"))?.scrollIntoView({ block: "center" });
            document.querySelector("#epg-date span").innerText = DateTime.fromFormat(activeDayEl.dataset.date, "yyyy-MM-dd").setLocale(language).toLocaleString(DateTime.DATE_FULL);
            if (!activeDayEl.previousElementSibling || activeDayEl.previousElementSibling.id === "epg-header") document.querySelector("#epg-date").classList.add("first-day");
            if (activeDayEl.nextElementSibling === null) document.querySelector("#epg-date").classList.add("last-day");
        }
        document.querySelectorAll(".epg-item-container.expandable .epg-description").forEach(el => {
            el.addEventListener("click", () => {
                el.closest(".epg-item-container").classList.toggle("expanded");
            });
        });
        document.querySelector("#search-results").scrollIntoView();
        document.querySelector("#channels").scrollIntoView();
        document.querySelector("#channels-column").scrollIntoView();
        if (document.querySelector("#epg-channel").offsetTop > 16) document.querySelector("#epg").classList.add("long-channel-name");
        mediumZoom(".epg-image:not(.no-image)", { background: "rgba(0, 0, 0, 0.8)", margin: window.matchMedia("(max-width: 100vh)").matches ? 16 : 160 });
    } else if (el.dataset.disabled != undefined) {
        alert(returnErrorMessage(el.dataset.disabled));
    };
};

const isElementInViewport = (el) => {
    let rect = el.getBoundingClientRect();
    return rect.top >= 0 && rect.left >= 0 && rect.bottom <= (window.innerHeight || document.documentElement.clientHeight) && rect.right <= (window.innerWidth || document.documentElement.clientWidth);
};
const sourceHeaderOnScroll = () => {
    requestAnimationFrame(() => {
        if (!categoryIndexes || categoryIndexes.length <= 1) return;
        const channelsEl = document.querySelector("#channels");
        const sourceHeader = document.querySelector(".source-header");
        if (!channelsEl || !sourceHeader) return;

        const headerStickyH = !sourceHeader.hasAttribute("hidden") ? sourceHeader.offsetHeight : 0;
        const preListH = virtualList.topSpacer ? Math.max(0, virtualList.topSpacer.offsetTop - headerStickyH) : 0;
        const contentY = Math.max(0, channelsEl.scrollTop - preListH + 12);
        const isAndroidTv = new URLSearchParams(location.search).get("androidtv") !== null;
        const topIdx = isAndroidTv
            ? Math.max(0, zappr.channels.length - 1)
            : virtualList.findStartIndex(contentY);

        const activeCatIdx = Math.max(0, categoryIndexes.findLastIndex(idx => topIdx >= idx));
        const currentSource = activeCatIdx > 0 && zappr.channels[categoryIndexes[activeCatIdx]]
            ? zappr.channels[categoryIndexes[activeCatIdx]].categorySeparator
            : getMainSourceLabel();

        if (lastSource !== currentSource || currentCategory !== activeCatIdx) {
            const curSrcEl = sourceHeader.querySelector(".current-source");
            if (curSrcEl) curSrcEl.innerText = currentSource;
            lastSource = currentSource;
            currentCategory = activeCatIdx;
            if (currentCategory === 0) {
                sourceHeader.classList.remove("last-source");
                sourceHeader.classList.add("first-source");
            } else if (currentCategory === categoryIndexes.length - 1) {
                sourceHeader.classList.remove("first-source");
                sourceHeader.classList.add("last-source");
            } else {
                sourceHeader.classList.remove("first-source");
                sourceHeader.classList.remove("last-source");
            }
        }
    });
};

let epgUpdateLastCallTime = 0;
let epgUpdateTimeoutID = null;

const virtualList = new VirtualList({
    container: document.querySelector("#channels"),
    items: zappr.channels,
    initialItemHeights: channelElementHeights,
    renderFunction: (item, index) => generateChannelHTML(item),
    onScroll: () => {
        if (!navigator.userAgent.includes("Firefox")) updateHbbTVChannelsHeight();
        if (fastChannelsPresent) sourceHeaderOnScroll();

        const now = Date.now();
        const elapsed = now - epgUpdateLastCallTime;
        const wait = Math.max(0, 500 - elapsed);

        clearTimeout(epgUpdateTimeoutID);

        epgUpdateTimeoutID = setTimeout(() => {
            updateCurrentlyPlayingEPG();
            epgUpdateLastCallTime = Date.now();
        }, wait);
    },
    onClick: channelOnClick,
    manualClassName: "header"
});
virtualList.render();

document.querySelector("#loading").classList.add("loaded");
document.querySelector("#loading").animate({
    opacity: 0
}, {
    duration: 250,
    easing: "ease",
    fill: "forwards"
});

const scrollToCategory = (catIdx) => {
    if (!categoryIndexes || categoryIndexes.length <= 1) return;
    const clampedIdx = Math.max(0, Math.min(catIdx, categoryIndexes.length - 1));
    const channelsEl = document.querySelector("#channels");
    const sourceHeader = document.querySelector(".source-header");
    if (clampedIdx === 0) {
        channelsEl.scrollTo({ top: 0, behavior: "smooth" });
        return;
    }
    const targetItemIndex = categoryIndexes[clampedIdx];
    const headerStickyH = sourceHeader && !sourceHeader.hasAttribute("hidden") ? sourceHeader.offsetHeight : 0;
    const preListH = virtualList.topSpacer ? Math.max(0, virtualList.topSpacer.offsetTop - headerStickyH) : 0;
    const targetOffset = (virtualList.itemOffsets[targetItemIndex] || 0) + preListH;
    channelsEl.scrollTo({ top: targetOffset, behavior: "smooth" });
};

const prevSourceBtn = document.querySelector(".source-header .previous");
const nextSourceBtn = document.querySelector(".source-header .next");
if (prevSourceBtn) {
    prevSourceBtn.addEventListener("click", () => {
        scrollToCategory(currentCategory - 1);
    });
}
if (nextSourceBtn) {
    nextSourceBtn.addEventListener("click", () => {
        scrollToCategory(currentCategory + 1);
    });
}

const adultChannelConfirmation = async (night = false) => {
    createModal({
        title: locale["warning"],
        text: night ? locale["adultNightText"] : locale["adultText"],
        buttons: [{
            type: "primary",
            href: "#",
            text: locale["continue"]
        },
        {
            type: "secondary",
            href: "javascript:window.zappr.closeModal();",
            text: locale["cancel"]
        }]
    });

    document.querySelector(".modal .button.primary").addEventListener("click", () => {
        window.sessionStorage.setItem(`${night ? "nightAdult" : "adult"}ChannelConfirmation`, true);
        window.zappr.closeModal();
        document.querySelector(".channel.watching").click();
    });
};

const addAutoRestart = (el, startTime, manual) => {
    if (!el.querySelector(".epg-restart")) {
        el.querySelector(".epg-buttons").insertAdjacentHTML("beforeend", `<div class="epg-restart${manual ? " manual": ""}"><img src="${new URL("/assets/icons/restart.svg", import.meta.url)}">Restart</div>`);
        el.querySelector(".epg-restart").addEventListener("click", () => {
            if (!document.querySelector(`iframe[src*="clearkey/"]`)) player.currentTime(player.liveTracker.liveCurrentTime() - ((DateTime.now().ts - startTime) / 1000) + 10);
            else {
                const clearkeyWindow = document.querySelector(`iframe[src*="clearkey/"]`).contentWindow;
                const clearkeyPlayer = clearkeyWindow.document.querySelector("video");
                clearkeyPlayer.currentTime = clearkeyWindow.player.seekRange().end - (((DateTime.now().ts - startTime) / 1000) + 10);
            };
            el.classList.add("restart-soon");
            setTimeout(() => {
                el.classList.remove("restart-soon");
            }, 10000);
        });
    } else el.querySelector(".epg-restart").remove();
};

let manualRestart = {
    fetchCache: {},
    run: async (channel, source, data) => {
        let seekToStart = () => {};
        switch (source) {
            case "la7":
                await fetch(`https://www.la7.it/getVideoInfoHbbtv?nid=${data}`)
                    .then(response => response.json())
                    .then(async json => {
                        if (json.node.field_geolock_italia?.und[0]?.value === "1") {
                            alert("Il restart per questo programma non è disponibile al di fuori dell'Italia.")
                        } else if (json.node.field_drm?.und[0]?.value === "1") {
                            alert("Il restart per questo programma è protetto da DRM e non può essere riprodotto.")
                        } else await loadStream({ type: "direct", url: json.video.urlMP4, name: `${channel.dataset.name} (restart)`, lcn: channel.dataset.lcn, logo: channel.dataset.logo });
                    });
                break;

            case "sky":
                await loadStream({ type: "hls", url: data.url, name: `${channel.dataset.name} (restart)`, lcn: channel.dataset.lcn, logo: channel.dataset.logo });
                seekToStart = () => {
                    if (player.liveTracker.isLive()) player.currentTime(player.liveTracker.liveCurrentTime() - ((DateTime.now().ts - data.startTime) / 1000) + 10);
                    player.off("loadeddata", seekToStart);
                };
                player.on("loadeddata", seekToStart);
                break;

            case "wbd":
                const startTime = DateTime.fromMillis(data.startTime);
                const chunkStart = startTime.set({
                    minutes: Math.floor(startTime.minute / data.epgChunkSize) * data.epgChunkSize,
                    seconds: 0,
                    milliseconds: 0
                });
                const chunkEnd = chunkStart.plus({ minutes: data.epgChunkSize });

                const epgChunk = await fetch(`${data.epgEndpoint}/${data.id}/${chunkStart.ts}-${chunkEnd.ts}.json`)
                    .then(response => response.json());

                const programs = epgChunk.data.schedule.filter(el => el.segmentNo && el.segmentNo === 1);
                if (programs.length >= 1) {
                    let playoutStartTime = parseInt(programs.reduce((previous, current) => Math.abs(current.startts - DateTime.now().ts) < Math.abs(previous.startts - DateTime.now().ts) ? current : previous).startts) / 1000;

                    const authToken = await fetch("https://public.aurora.enhanced.live/token?realm=it")
                        .then(response => response.json())
                        .then(json => json.data.attributes.token);

                    const hlsURL = await fetch("https://public.aurora.enhanced.live/playback/v3/channelPlaybackInfo", {
                        method: "POST",
                        headers: {
                            "Authorization": `Bearer ${authToken}`,
                            "Content-Type": "application/json"
                        },
                        body: JSON.stringify({
                            deviceInfo: {
                                adBlocker: false,
                                drmSupported: false,
                                hdrCapabilities: ["SDR"],
                                hwDecodingCapabilities: [],
                                soundCapabilities: ["STEREO"]
                            },
                            wisteriaProperties: {
                                device: {
                                    browser: {
                                        name: "chrome",
                                        version: "38"
                                    },
                                    type: "desktop"
                                },
                                platform: "desktop"
                            },
                            channelId: data.restartID
                        })
                    })
                        .then(response => response.json())
                        .then(json => json.data.attributes.streaming[0].url);

                    const canRestart = await fetch(`${hlsURL}&aws.manifestsettings=start:${playoutStartTime}`)
                        .then(response => response.ok);

                    if (canRestart) {
                        await loadStream({ type: "hls", url: `${hlsURL}&aws.manifestsettings=start:${playoutStartTime}`, name: `${channel.dataset.name} (restart)`, lcn: channel.dataset.lcn, logo: channel.dataset.logo });
                        seekToStart = () => {
                            if (player.liveTracker.isLive()) player.currentTime(data.buffer / 1000);
                            player.off("loadeddata", seekToStart);
                        };
                        player.on("loadeddata", seekToStart);
                    } else {
                        alert(locale["restartUnavailable"]);
                    };
                } else {
                    alert(locale["restartUnavailable"]);
                };
                
                break;

        };
    },
    addButton: (el, channel, source, data) => {
        el.querySelector(".epg-buttons").insertAdjacentHTML("beforeend", `<div class="epg-restart manual"><img src="${new URL("/assets/icons/restart.svg", import.meta.url)}">Restart</div>`);
        el.querySelector(".epg-restart").addEventListener("click", async () => {
            await manualRestart.run(channel, source, data);
            el.classList.add("restart-soon");
            setTimeout(() => {
                el.classList.remove("restart-soon");
            }, 10000);
        });
    },
    check: async (channel, els) => {
        for (const el in els) {
            const source = channel.dataset.manualRestartSource;
            const id = channel.dataset.manualRestartId;
            const startTime = DateTime.fromMillis(parseInt(els[el].dataset.startTime));
            const rangeStart = startTime.minus({ minutes: 2.5 }).ts;
            const rangeEnd = startTime.plus({ minutes: 2.5 }).ts;
            let json;

            switch (source) {
                case "la7":
                    if (manualRestart.fetchCache[source] && manualRestart.fetchCache[source][id]) json = manualRestart.fetchCache[source][id];
                    else {
                        json = await fetch(`https://www.la7.it/la7it_palinsesto_service_getrepliche/${id}?s=hbbtv`)
                            .then(response => response.json());
                        manualRestart.fetchCache[source] = {};
                        manualRestart.fetchCache[source][id] = json;
                    };

                    json[Object.keys(json)[0]].forEach(entry => {
                        let entryStartHour = entry.ora.split(" ")[0];
                        let entryStartTime = DateTime.fromFormat(entry.data, "dd/MM/yyyy").setZone("Europe/Rome").startOf("day").set({
                            hour: entryStartHour.split(":")[0],
                            minutes: entryStartHour.split(":")[1]
                        }).ts;
                        if (entryStartTime.hour < 6) entryStartTime = entryStartTime.plus({ days: 1 });
                        if (entryStartTime >= rangeStart && entryStartTime <= rangeEnd) manualRestart.addButton(els[el], channel, source, entry.nid);
                        else if (startTime.ts >= DateTime.now().ts - ((player.seekable().end(0) - player.seekable().start(0)) * 1000) && startTime.ts <= DateTime.now().ts && !els[el].classList.contains("on-air")) addAutoRestart(els[el], startTime.ts, true);
                    });
                    
                    if (els[el].classList.contains("on-air")) {
                        const onAirStartTime = await fetch(`https://static.iltrovatore.it/StreamingStatus/${id}.rivedi2.txt`)
                            .then(response => response.text())
                            .then(text => DateTime.fromFormat(text.split("\t")[0], "yyyy.MM.dd-hh.mm.ss").toMillis());
                        addAutoRestart(els[el], onAirStartTime, true);
                    };
                    break;

                case "sky":
                    if (ipLocation === selectedCountry) {
                        if (manualRestart.fetchCache[source] && manualRestart.fetchCache[source][id]) json = manualRestart.fetchCache[source][id];
                        else {
                            json = await fetch(`https://hbbtv.sky.it/api/playout/${id}/enhanced`)
                                .then(response => response.json());
                            manualRestart.fetchCache[source] = {};
                            manualRestart.fetchCache[source][id] = json;
                        };
    
                        json.epgList.filter(entry => entry.isRestartable).forEach(entry => {
                            let entryStartTime = DateTime.fromISO(entry.epgEventStart).setZone("Europe/Rome").ts;
                            if (entryStartTime >= rangeStart && entryStartTime <= rangeEnd && !entry.restartUrl.includes("undefined") && entryStartTime < DateTime.now().ts) manualRestart.addButton(els[el], channel, source, {
                                url: entry.restartUrl,
                                startTime: startTime.ts
                            });
                        });
                    };
                    break;

                case "wbd":
                    if (ipLocation === selectedCountry) {
                        if (manualRestart.fetchCache[source] && manualRestart.fetchCache[source][id]) json = manualRestart.fetchCache[source][id];
                        else {
                            let channelModulesURL = await fetch(`https://datahub.enhanced.tools/live/it/${id}.json`)
                                .then(response => response.json())
                                .then(json => json.containers[0].configUrl.replaceAll("http://", "https://"));

                            let channelModules = await fetch(channelModulesURL)
                                .then(response => response.json());
                            let channelConfigURL = channelModules.bundles.filter(el => el.javascript.module === "galaxy")[0].javascript.configUrl.replaceAll("http://", "https://");
                            let channelConfig = await fetch(channelConfigURL)
                                .then(response => response.json());

                            let startOverWindow = parseInt(channelConfig.startOverWindow) * 1000;
                            let restartID = channelConfig.launchers.filter(el => el.style === "restart")[0].interactiveItem.action.payload.id;

                            let epgConfig = await fetch(`https://datahub.enhanced.tools/configs/bundles/epg/config.json`)
                                .then(response => response.json());
                                
                            json = {
                                startOverWindow: startOverWindow,
                                epgConfig: epgConfig,
                                restartID: restartID,
                                channelID: channelModules.currentChannel.name
                            };

                            manualRestart.fetchCache[source] = {};
                            manualRestart.fetchCache[source][id] = json;
                        };
    
                        if (startTime.ts > DateTime.now().ts - json.startOverWindow && startTime.ts < DateTime.now().ts && els[el].classList.contains("on-air")) {
                            manualRestart.addButton(els[el], channel, source, {
                                buffer: parseInt(json.epgConfig.channelDelay),
                                epgEndpoint: new URL(json.epgConfig.epgApiEndpoint).origin,
                                epgChunkSize: parseInt(json.epgConfig.epgChunkSize),
                                id: json.channelID,
                                restartID: json.restartID,
                                startTime: startTime.ts
                            });
                        };
                    };
                    break;
            };
        };
    },
};

const updateRestartablePrograms = async (manual = false) => {
    if (manual && document.querySelector(`.channel[data-epg-source="${document.querySelector("#epg").dataset.epgSource}"][data-epg-id="${document.querySelector("#epg").dataset.epgId}"]:not(.watching)`)) {
        document.querySelector(".epg-item-container.on-air .epg-start-time:not(.clickable)").addEventListener("click", () => {
            document.querySelector(`.channel[data-epg-source="${document.querySelector("#epg").dataset.epgSource}"][data-epg-id="${document.querySelector("#epg").dataset.epgId}"]`).click();
            document.querySelector(`.channel[data-epg-source="${document.querySelector("#epg").dataset.epgSource}"][data-epg-id="${document.querySelector("#epg").dataset.epgId}"] .channel-program`).click();
        });
        document.querySelector(".epg-item-container.on-air .epg-start-time:not(.clickable)").classList.add("clickable");
    };
    if (manual) manualRestart.fetchCache = {};  
    document.querySelectorAll(".epg-restart:not(.manual)").forEach(el => el.remove());
    if (document.querySelector(".channel.watching") && document.querySelector(".channel.watching").dataset.epgSource && document.querySelector("#channels-column").classList.contains("epg-visible") && document.querySelector(`#epg[data-epg-source="${document.querySelector(".channel.watching").dataset.epgSource}"][data-epg-id="${document.querySelector(".channel.watching").dataset.epgId}"]`)) {
        document.querySelectorAll(".epg-item-container").forEach(el => {
            if ((parseInt(el.dataset.startTime) >= DateTime.now().ts - ((player.seekable().end(0) - player.seekable().start(0)) * 1000) && parseInt(el.dataset.startTime) <= DateTime.now().ts) && !document.querySelector(".channel.watching").dataset.manualRestartSource) {
                addAutoRestart(el, parseInt(el.dataset.startTime));
            };
        });
        if (manual) await manualRestart.check(document.querySelector(".channel.watching"), Array.from(document.querySelectorAll(".epg-item-container")));
    };
};

const selectChannel = async (channel, zapping, scroll = false) => {
    const searchInput = document.querySelector("#search-input input");
    if (searchInput) searchInput.value = "";
    document.querySelector("#search-results").style.display = "none";
    document.querySelector("#channels").style.display = "block";
    document.querySelector("#search").innerHTML = "";
    document.querySelector("#search-results").innerHTML = "";
    let targetedChannel;

    if (typeof(channel) === "number" || typeof(channel) === "string") targetedChannel = document.querySelector(`[data-lcn="${channel}"]`);
    else if (typeof(channel) === "object") targetedChannel = channel;
    
    if (targetedChannel === null) {
        let parentChannel = channel.toString();
        if (parentChannel.includes(".")) parentChannel = parentChannel.split(".")[0];
        const channelIndex = zappr.channels.indexOf(zappr.channels.filter(el => el.lcn === parseInt(parentChannel))[0]);
        virtualList.scrollToIndex(channelIndex);
        updateCurrentlyPlayingEPG();
        
        if (typeof(channel) === "number" || typeof(channel) === "string") targetedChannel = document.querySelector(`[data-lcn="${channel}"]`);
        else if (typeof(channel) === "object") targetedChannel = channel;
    };
    setTimeout(() => {
        try {
            targetedChannel.scrollIntoView({
                block: "center",
                behavior: "smooth"
            });
        } catch {};
    }, targetedChannel != undefined && targetedChannel.dataset.lcn.includes(".") && !zapping ? 250 : 0);
    document.querySelectorAll(".highlighted").forEach(el => el.classList.remove("highlighted"));
    targetedChannel.classList.add("highlighted");

    if (targetedChannel.parentElement.className === "hbbtv-channels" && !targetedChannel.parentElement.previousElementSibling.classList.contains("clicked")) {
        targetedChannel.parentElement.previousElementSibling.click();
    };
    if (zapping) {
        if (targetedChannel.previousElementSibling != null) {
            targetedChannel.previousElementSibling.classList.remove("highlighted");
        }
        if (targetedChannel.previousElementSibling != null && targetedChannel.previousElementSibling.querySelector(".channel") != null) {
            targetedChannel.previousElementSibling.querySelector(".channel").classList.remove("highlighted");
        }
        if (targetedChannel.parentElement.className === "hbbtv-container") {
            if (targetedChannel.parentElement.previousElementSibling.querySelector(".channel") != null) {
                targetedChannel.parentElement.previousElementSibling.querySelector(".channel").classList.remove("highlighted");
            } else {
                targetedChannel.parentElement.previousElementSibling.classList.remove("highlighted");
            };
        };
        if (targetedChannel.nextElementSibling != null) {
            targetedChannel.nextElementSibling.classList.remove("highlighted");
        }
        if (targetedChannel.nextElementSibling != null && targetedChannel.nextElementSibling.querySelector(".channel") != null) {
            targetedChannel.nextElementSibling.querySelector(".channel").classList.remove("highlighted");
        }
        if (targetedChannel.parentElement.className === "hbbtv-container") {
            if (targetedChannel.parentElement.nextElementSibling.querySelector(".channel") != null) {
                targetedChannel.parentElement.nextElementSibling.querySelector(".channel").classList.remove("highlighted");
            } else {
                targetedChannel.parentElement.nextElementSibling.classList.remove("highlighted");
            };
        };
    };

    if (!scroll) {
        targetedChannel.focus();
        targetedChannel.click();
    };
};

const toggleNightAdultChannelsStyle = () => {
    const now = new Date();
    const currentHour = now.getHours();
    const nextToggleTime = new Date();
    
    if (currentHour >= 23 || currentHour < 7) {
        nightAdultChannelsStyle.media = "not all";
        nextToggleTime.setHours(7, 0, 0, 0);
        if (currentHour >= 23) {
            nextToggleTime.setDate(nextToggleTime.getDate() + 1);
        }
    } else {
        nightAdultChannelsStyle.media = "";
        nextToggleTime.setHours(23, 0, 0, 0);
        if (currentHour < 7) {
            nextToggleTime.setDate(nextToggleTime.getDate() - 1);
        }
    };

    setTimeout(toggleNightAdultChannelsStyle, nextToggleTime.getTime() - now.getTime());
};

toggleNightAdultChannelsStyle();

const keydownHandler = (e) => {
    const activeTag = document.activeElement?.tagName;
    if (activeTag !== "INPUT" && activeTag !== "SELECT" && activeTag !== "TEXTAREA") {
        if (e.code === "Escape" && document.querySelector(".modal") != null && document.querySelector(".modal").classList.contains("is-visible")) window.zappr.closeModal();

        if (["Backspace", "Delete", "NumpadEnter", "Enter", "Escape", "PageUp", "PageDown"].includes(e.code) || e.key === "." || e.code.startsWith("Digit") || (e.code.startsWith("Numpad") && e.code.length === 7)) {
            e.preventDefault();
            e.stopImmediatePropagation();
            e.stopPropagation();
        };
        const lcnTypingElement = document.querySelector("#lcn-typing"),
            lcnTypedElement = document.querySelector("#lcn-typed"),
            controlsElement = document.querySelector("#controls");
        
        let matchedChannel = window.zappr.channels.filter(ch => String(ch.lcn) === lcnTypedElement.innerText || ch.lcn === parseInt(lcnTypedElement.innerText));

        if (lcnTypedElement.innerText.includes(".") && matchedChannel.length > 0) {
            const exactDecimal = matchedChannel.filter(ch => String(ch.lcn) === lcnTypedElement.innerText);
            if (exactDecimal.length > 0) {
                matchedChannel = exactDecimal;
            } else if ((matchedChannel[0].hbbtv && matchedChannel[0].hbbtv.filter(subch => subch.sublcn == lcnTypedElement.innerText.split(".")[1]).length === 0) || !matchedChannel[0].hbbtv) {
                matchedChannel = [];
            }
        };
        
        if (!multipleChannelSelection && e.code.startsWith("Digit") || (e.code.startsWith("Numpad") && e.code.length === 7) || e.key === "." || e.code === "NumpadDecimal") {
            typingLCN = true;
            lcnTypingElement.style.display = "block";
            if (!(e.key === "." && lcnTypedElement.innerText.includes("."))) {
                lcnTypedElement.innerText += e.code.startsWith("Digit") || e.key === "." ? e.key : e.code.replaceAll("Numpad", "").replaceAll("Decimal", ".");
            };
        };

        if (typingLCN) {
            switch(e.code) {
                case "Backspace":
                case "Delete":
                case "NumpadDivide":
                case "NumpadMultiply":
                case "NumpadSubtract":
                    if (multipleChannelSelection) multipleChannelSelection = false;
                    if (lcnTypedElement.innerText.slice(0, -1) === "") {
                        lcnTypingElement.style.display = "none";
                    };
                    lcnTypedElement.innerText = lcnTypedElement.innerText.slice(0, -1);
                    break;

                case "NumpadEnter":
                case "Enter":
                    if (matchedChannel.length != 0 && lcnTypedElement.innerText.slice(-1) != ".") {
                        if (matchedChannel.length > 1) {
                            multipleChannelSelection = true;
                        } else {
                            selectChannel(lcnTypedElement.innerText);
                            lcnTypingElement.style.display = "none";
                            lcnTypedElement.innerText = "";
                            typingLCN = false;
                        };
                    } else {
                        lcnTypingElement.classList.add("shaking");
                        setTimeout(() => {
                            lcnTypingElement.classList.remove("shaking");
                        }, 500);
                    };
                    break;

                case "Escape":
                    lcnTypingElement.style.display = "none";
                    lcnTypedElement.innerText = "";
                    typingLCN = false;
                    break;

            };

        };

        if (multipleChannelSelection) {
            const optionsStr = matchedChannel.map((channel, index) =>
                locale["lcnMultiFor"].replace("{index}", index + 1).replace("{name}", escapeHTML(channel.name))
            ).join(",<br>");
            controlsElement.innerHTML = locale["lcnMultiPrompt"].replace("{options}", optionsStr);

            if (e.code.startsWith("Digit") || (e.code.startsWith("Numpad") && e.code.length === 7)) {
                const number = e.code.startsWith("Digit") ? e.key : e.code.replaceAll("Numpad", "");

                if (number <= matchedChannel.length && number != 0 && [number - 1] != undefined) {
                    selectChannel(matchedChannel[number - 1].lcn, false, true);
                    selectChannel(document.querySelector(`.channel[data-name="${matchedChannel[number - 1].name}"][data-lcn="${matchedChannel[number - 1].lcn}"]`));
                    lcnTypingElement.style.display = "none";
                    lcnTypedElement.innerText = "";
                    controlsElement.innerHTML = locale["lcnTyping"];
                    typingLCN = false;
                    multipleChannelSelection = false;
                };
            } else if (e.code === "Escape") {
                lcnTypingElement.style.display = "none";
                lcnTypedElement.innerText = "";
                controlsElement.innerHTML = locale["lcnTyping"];
                typingLCN = false;
                multipleChannelSelection = false;
            };
        };

        if (e.code === "PageUp" || e.code === "PageDown") {
            if (currentlyPlaying === "") {
                const firstChannel = document.querySelector(".channel");
                if (firstChannel) selectChannel(firstChannel);
            } else {
                const firstChannel = document.querySelectorAll(".channel")[0];
                const lastChannel = document.querySelectorAll(".channel")[document.querySelectorAll(".channel").length - 1];
                if (currentlyPlaying === firstChannel) {
                    target = e.code === "PageUp" ? lastChannel : currentlyPlaying.nextElementSibling;
                } else if (currentlyPlaying === lastChannel) {
                    target = e.code === "PageDown" ? firstChannel : currentlyPlaying.previousElementSibling;
                } else if (currentlyPlaying.parentElement.classList.contains("hbbtv-container")) {
                    target = e.code === "PageUp" ? currentlyPlaying.parentElement.previousElementSibling : currentlyPlaying.parentElement.nextElementSibling;
                } else if (currentlyPlaying.parentElement.classList.contains("hbbtv-channels") && currentlyPlaying.previousElementSibling === null) {
                    target = e.code === "PageUp" ? currentlyPlaying.parentElement.parentElement.querySelector(".channel") : currentlyPlaying.nextElementSibling;
                } else {
                    target = e.code === "PageUp" ? currentlyPlaying.previousElementSibling : currentlyPlaying.nextElementSibling;
                };

                if (target) {
                    if (target.classList.contains("hbbtv-container")) {
                        target = target.querySelector(".channel");
                    } else if (target.classList.contains("hbbtv-enabler")) {
                        target = target.parentElement.nextElementSibling;
                    } else if (target.classList.contains("category") || target.classList.contains("channel-category")) {
                        target = e.code === "PageUp" ? target.previousElementSibling : target.nextElementSibling;
                        if (target && target.classList.contains("hbbtv-container")) target = target.querySelector(".channel");
                    };
                };

                if (target != undefined) {
                    selectChannel(target, true);
                };
            };

        };
    };

    if (new URLSearchParams(location.search).get("androidtv") != null) {
        let allNavigableElements = Array.from(document.querySelectorAll("*:not(.hbbtv-channels) > .channel:not(.hbbtv-app), .hbbtv-enabler, .hbbtv-enabler.clicked + .hbbtv-channels .channel"));
        if (document.querySelector(".source-header") && (document.querySelector("#channels").scrollTop === 0 || document.querySelector(".source-header .androidtv-active"))) allNavigableElements = Array.from(document.querySelectorAll(".source-header.first-source .next, .source-header.last-source .previous, .source-header:not(.first-source, .last-source) .previous, .source-header:not(.first-source, .last-source) .next")).concat(allNavigableElements);
        
        if (window.location.hash != "#canPressBack") window.location.hash = "canPressBack";
        if (!document.querySelector("#settings").classList.contains("visible")) {
            e.preventDefault();
            if (e.code === "ArrowUp" || e.code === "ArrowDown") {
                if (document.querySelector(".channel.watching") != null && document.querySelector("#channels-column").style.display === "none") {
                    if (document.querySelector(".androidtv-active")) document.querySelector(".androidtv-active").classList.remove("androidtv-active");
                    document.querySelector(".channel.watching").classList.add("androidtv-active");
                    allNavigableElements[currentIndex].scrollIntoView({ block: "center" });
                } else {
                    if (document.querySelector(".androidtv-active")) currentIndex = allNavigableElements.indexOf(document.querySelector(".androidtv-active"));
                    if (e.code === "ArrowUp") {
                        if (currentIndex != 0) currentIndex = currentIndex - 1;
                    } else if (e.code === "ArrowDown") {
                        if (currentIndex != allNavigableElements.length - 1) currentIndex = currentIndex + 1;
                    };
                    if (document.querySelector(".androidtv-active")) document.querySelector(".androidtv-active").classList.remove("androidtv-active");
                    allNavigableElements[currentIndex].classList.add("androidtv-active");
                    if (allNavigableElements[currentIndex].classList.contains("channel") || allNavigableElements[currentIndex].classList.contains("hbbtv-mosaic")) allNavigableElements[currentIndex].scrollIntoView({ block: "center" })
                    else if (allNavigableElements[currentIndex].classList.contains("hbbtv-enabler")) allNavigableElements[currentIndex].previousElementSibling.scrollIntoView({ block: "center" });
                };
                document.querySelector("#channels-column").style.display = "block";
                document.querySelector("#overlays").classList.remove("full-width");
            };
            if (e.key === "Enter" || e.key === " " || e.key === "MediaPlayPause") {
                if (document.querySelector("#channels-column").style.display === "none") {
                    if (player.paused()) player.play()
                    else player.pause()
                } else if (document.querySelector("#channels-column").style.display != "none" && e.key != "MediaPlayPause") {
                    if (document.querySelector(".androidtv-active")) document.querySelector(".androidtv-active").click();
                };
            } else if ((e.key === "ArrowLeft" || e.key === "ArrowRight" || e.key === "MediaRewind" || e.key === "MediaFastForward") && document.querySelector("#channels-column").style.display === "none") {
                player.userActive(true);
                if (e.key === "ArrowLeft" || e.key === "MediaRewind") player.currentTime(player.currentTime() - 5)
                else if (e.key === "ArrowRight" || e.key === "MediaFastForward") player.currentTime(player.currentTime() + 5);
            } else if (e.key === "ArrowRight" && document.querySelector("#channels-column").style.display != "none" && document.querySelector("iframe") === null && document.querySelector("#hide-player").media === "not all") {
                document.querySelector("#channels-column").style.display = "none";
                document.querySelector("#overlays").classList.add("full-width");
            };
        } else {
            if (e.key === "Enter" || e.key === " ") {
                if (document.querySelector(":focus") != null) document.querySelector(":focus").click()
            };
        };
    };
};

let currentIndex = -1;
window.addEventListener("keydown", keydownHandler);

document.querySelectorAll(".tooltip").forEach(el => {
    el.addEventListener("click", async () => {
        document.querySelectorAll(`.tooltip-content:not(${el.dataset.target})`).forEach(el => {
            el.classList.remove("visible");
        });
        document.querySelector(el.dataset.target).classList.toggle("visible");
        if (el.dataset.target === "#news" && document.querySelector("#news").classList.contains("news-not-loaded")) {
            await fetch(locale["newsURL"])
                .then(response => response.text())
                .then(xml => {
                    const rss = new DOMParser().parseFromString(xml, "application/xml");
                    const posts = rss.querySelectorAll("item");
                    posts.forEach(post => {
                        const postContent = new DOMParser().parseFromString(post.querySelector("description").textContent, "text/html");
                        if (!postContent.body.innerText.includes("⠀")) {
                            const postLink = postContent.querySelector("a:not(.mention, .hashtag)") != null ? postContent.querySelector("a:not(.mention, .hashtag)").getAttribute("href") : post.querySelector("link").textContent;
                            if (postContent.querySelector("a:not(.mention, .hashtag)") != null) {
                                postContent.querySelectorAll("a:not(.mention, .hashtag)").forEach(link => {
                                    link.remove();
                                });
                            };
                            if (postContent.querySelector(":empty") != null) {
                                postContent.querySelectorAll(":empty").forEach(paragraph => {
                                    paragraph.remove();
                                });
                            };
                            document.querySelector("#news-list").insertAdjacentHTML("afterbegin", `
                                <div class="news-item">
                                    <a class="news-content" href="${postLink}" target="_blank">
                                        <span class="news-date">${DateTime.fromRFC2822(post.querySelector("pubDate").textContent).setLocale(language).toLocaleString()}</span>
                                        ${Array.from(postContent.querySelectorAll("p")).map(paragraph => paragraph.innerText).join("<br><br>")}
                                    </a>
                                    ${post.children[post.children.length - 1].tagName === "media:content" && post.children[post.children.length - 1].getAttribute("type").startsWith("image/")
                                        ? `<img class="news-image" src="${post.children[post.children.length - 1].getAttribute("url").replaceAll("/original/", "/small/")}" data-zoom-src="${post.children[post.children.length - 1].getAttribute("url")}">`
                                        : ""
                                    }
                                </div>
                            `)
                        };
                    });
                });
            
            mediumZoom(".news-image", { background: "rgba(0, 0, 0, 0.8)", margin: 32 });
            document.querySelector("#news").classList.remove("news-not-loaded");
        };
    });
});

// https://stackoverflow.com/a/67240166/4168960
const updateSelectWidth = (e) => {
    const target = e;
    if (target.children.length >= 1) {
        let tempSelect = document.createElement("select"),
            tempOption = document.createElement("option");

        const activeOpt = target.options?.[target.selectedIndex] || target.querySelector("[selected]") || target.querySelector("option");
        tempOption.textContent = activeOpt ? activeOpt.textContent : "";
        tempSelect.style.cssText += `
            visibility: hidden;
            position: fixed;
        `;
        tempSelect.appendChild(tempOption);
        target.after(tempSelect);

        const tempSelectWidth = tempSelect.getBoundingClientRect().width;
        target.style.width = `${tempSelectWidth}px`;
        tempSelect.remove();
    };
};

document.querySelector("#region").addEventListener("change", e => {
    if (document.querySelector("#region [selected]")) document.querySelector("#region [selected]").removeAttribute("selected");
    if (new URLSearchParams(location.search).get("androidtv") === null) {
        const opt = document.querySelector(`#region option[value="${CSS.escape(e.target.value)}"]`);
        if (opt) opt.setAttribute("selected", "");
        const regionQuickEl = document.querySelector("#region-quick-select");
        if (regionQuickEl) regionQuickEl.value = e.target.value;
    }
    document.querySelector("#save-and-reload").removeAttribute("hidden");
    localStorage.setItem("region", document.querySelector("#region").value);
});

if (new URLSearchParams(location.search).get("androidtv") === null) {
    document.querySelectorAll("#settings select").forEach(el => {
        updateSelectWidth(el);
        el.addEventListener("change", e => updateSelectWidth(e.target))
    });
};

let epgIntervalStarted = false;
const loadEPGForCountry = async (countryCode) => {
    const countryMeta = countries[countryCode] || {};
    const toast = document.querySelector(".toast-notification-container");
    const hasAnyEpg = Boolean((countryMeta.hasEpg && countryMeta.location) || countryMeta.hasIptvEpg);
    if (!hasAnyEpg) {
        window.zappr.epg = {};
        updateCurrentlyPlayingEPG();
        if (toast) {
            toast.classList.remove("visible");
            toast.setAttribute("hidden", "");
        }
        return;
    }

    if (toast) toast.removeAttribute("hidden");
    let mergedEPG = {};

    const tasks = [];
    if (countryMeta.hasEpg && countryMeta.location) {
        if (zappr.config?.epg?.host) {
            tasks.push(
                fetch(getEPGURL(`${countryMeta.location}/national`))
                    .then(response => response.ok ? response.json() : {})
                    .then(async json => {
                        window.zappr.nationalEPG = json || {};
                        const region = localStorage.getItem("region");
                        if (region != null && region != "national") {
                            await fetch(getEPGURL(`${countryMeta.location}/regional/${region}`))
                                .then(response => response.ok ? response.json() : {})
                                .then(regJson => {
                                    window.zappr.regionalEPG = regJson || {};
                                    mergedEPG = merge({}, mergedEPG, window.zappr.nationalEPG, window.zappr.regionalEPG);
                                })
                                .catch(() => {
                                    mergedEPG = merge({}, mergedEPG, window.zappr.nationalEPG);
                                });
                        } else {
                            mergedEPG = merge({}, mergedEPG, window.zappr.nationalEPG);
                        }
                    })
                    .catch(() => {})
            );
        }
        tasks.push(
            fetch(`${zappr.config.channels.host}/epg/${countryCode}-dtt.json`)
                .then(response => response.ok ? response.json() : {})
                .then(dttEpg => {
                    mergedEPG = merge({}, dttEpg || {}, mergedEPG);
                })
                .catch(() => {})
        );
    }

    if (countryMeta.hasFast) {
        tasks.push(
            fetch(`${zappr.config.channels.host}/epg/${countryCode}-fast.json`)
                .then(response => response.ok ? response.json() : {})
                .then(fastEpg => {
                    mergedEPG = merge({}, mergedEPG, fastEpg || {});
                })
                .catch(() => {})
        );
    }

    if (countryMeta.hasIptvEpg) {
        tasks.push(
            fetch(`${zappr.config.channels.host}/epg/${countryCode}.json`)
                .then(response => response.ok ? response.json() : {})
                .then(iptvEpg => {
                    mergedEPG = merge({}, mergedEPG, iptvEpg || {});
                })
                .catch(() => {})
        );
    }

    await Promise.all(tasks);
    window.zappr.epg = mergedEPG;
    updateCurrentlyPlayingEPG();

    if (!epgIntervalStarted) {
        epgIntervalStarted = true;
        const now = DateTime.now();
        const nextQuarter = Math.ceil(now.second / 15) * 15;
        const secondTarget = nextQuarter === 60 ? now.plus({ minutes: 1 }).set({ second: 0, millisecond: 0 }) : now.set({ second: nextQuarter, millisecond: 0 });
        const delay = secondTarget.ts - now.ts;
        setTimeout(() => {
            updateCurrentlyPlayingEPG();
            setInterval(updateCurrentlyPlayingEPG, 15000);
        }, delay);
    }
    if (toast) {
        toast.classList.remove("visible");
        setTimeout(() => toast.setAttribute("hidden", ""), 500);
    }
};

const switchCountry = async (newCountry) => {
    if (!countries[newCountry]) return;
    selectedCountry = newCountry;
    localStorage.setItem("country", newCountry);

    // Sync settings country & region dropdowns
    if (countryDropdown) {
        countryDropdown.value = newCountry;
        const prevSelected = countryDropdown.querySelector("[selected]");
        if (prevSelected) prevSelected.removeAttribute("selected");
        const opt = countryDropdown.querySelector(`option[value="${newCountry}"]`);
        if (opt) opt.setAttribute("selected", "");
        updateSelectWidth(countryDropdown);
    }
    updateCountryPickerCurrent(newCountry);
    renderCountryPickerList(countrySearchInput ? countrySearchInput.value : "");

    populateRegionDropdown(newCountry);
    const regionEl = document.querySelector("#region");
    if (regionEl && regionEl.tagName === "SELECT") {
        updateSelectWidth(regionEl);
        if (regionEl.value && !regionEl.hasAttribute("hidden")) {
            selectedRegion = regionEl.value;
            localStorage.setItem("region", selectedRegion);
        } else {
            selectedRegion = null;
            localStorage.removeItem("region");
        }
    }

    // Reset active search & EPG panel
    const searchInput = document.querySelector("#search-input input");
    if (searchInput) searchInput.value = "";
    document.querySelector("#search-results").style.display = "none";
    document.querySelector("#search-results").innerHTML = "";
    document.querySelector("#search").innerHTML = "";
    document.querySelector("#channels").style.display = "block";
    document.querySelector("#channels-column").classList.remove("epg-visible", "epg-expanded", "search-visible");
    currentlyPlaying = "";
    clearNowPlayingUI();

    await fetchCountryData(newCountry, localStorage.getItem("region"));
    const newHeights = computeChannelHeights(zappr.channels);
    virtualList.setItems(zappr.channels, newHeights);
    if (fastChannelsPresent) sourceHeaderOnScroll();
    await loadEPGForCountry(newCountry);
};

const switchRegion = async (newRegion) => {
    selectedRegion = newRegion || "national";
    if (selectedRegion === "national") {
        localStorage.setItem("region", "national");
    } else {
        localStorage.setItem("region", selectedRegion);
    }

    const regionEl = document.querySelector("#region");
    if (regionEl && regionEl.tagName === "SELECT") {
        const prevSelected = regionEl.querySelector("[selected]");
        if (prevSelected) prevSelected.removeAttribute("selected");
        regionEl.value = selectedRegion;
        const opt = regionEl.querySelector(`option[value="${CSS.escape(selectedRegion)}"]`);
        if (opt) opt.setAttribute("selected", "");
        updateSelectWidth(regionEl);
    }
    const regionQuickEl = document.querySelector("#region-quick-select");
    if (regionQuickEl && regionQuickEl.value !== selectedRegion) {
        regionQuickEl.value = selectedRegion;
    }

    // Reset active search & EPG panel
    const searchInput = document.querySelector("#search-input input");
    if (searchInput) searchInput.value = "";
    document.querySelector("#search-results").style.display = "none";
    document.querySelector("#search-results").innerHTML = "";
    document.querySelector("#search").innerHTML = "";
    document.querySelector("#channels").style.display = "block";
    document.querySelector("#channels-column").classList.remove("epg-visible", "epg-expanded", "search-visible");
    currentlyPlaying = "";
    clearNowPlayingUI();

    await fetchCountryData(selectedCountry, selectedRegion);
    const newHeights = computeChannelHeights(zappr.channels);
    virtualList.setItems(zappr.channels, newHeights);
    if (fastChannelsPresent) sourceHeaderOnScroll();
    await loadEPGForCountry(selectedCountry);
};

const regionQuickSelectEl = document.querySelector("#region-quick-select");
if (regionQuickSelectEl) {
    regionQuickSelectEl.addEventListener("change", (e) => {
        switchRegion(e.target.value);
    });
}

const closeCountryPicker = () => {
    if (countryPickerDropdown) countryPickerDropdown.setAttribute("hidden", "");
    if (countryPickerBtn) countryPickerBtn.setAttribute("aria-expanded", "false");
};

if (countryPickerBtn && countryPickerDropdown) {
    countryPickerBtn.addEventListener("click", (e) => {
        e.stopPropagation();
        const isOpen = !countryPickerDropdown.hasAttribute("hidden");
        if (isOpen) {
            closeCountryPicker();
        } else {
            countryPickerDropdown.removeAttribute("hidden");
            countryPickerBtn.setAttribute("aria-expanded", "true");
            if (countrySearchInput) {
                countrySearchInput.value = "";
                renderCountryPickerList("");
                countrySearchInput.focus();
            }
        }
    });

    if (countrySearchInput) {
        countrySearchInput.addEventListener("input", (e) => {
            renderCountryPickerList(e.target.value);
        });
        countrySearchInput.addEventListener("keydown", (e) => {
            if (e.key === "Escape") {
                closeCountryPicker();
                countryPickerBtn.focus();
            } else if (e.key === "Enter") {
                const firstOption = countryPickerList?.querySelector(".country-option");
                if (firstOption) {
                    closeCountryPicker();
                    switchCountry(firstOption.dataset.country);
                }
            }
        });
    }

    if (countryPickerList) {
        countryPickerList.addEventListener("click", (e) => {
            const option = e.target.closest(".country-option");
            if (!option) return;
            closeCountryPicker();
            switchCountry(option.dataset.country);
        });
    }

    document.addEventListener("click", (e) => {
        if (!e.target.closest("#country-picker")) {
            closeCountryPicker();
        }
    });
}

document.querySelector("#save-and-reload").addEventListener("click", () => {
    localStorage.setItem("region", new URLSearchParams(location.search).get("androidtv") === null ? document.querySelector("#region").value : document.querySelector("#region input:checked").value);
    location.reload();
});

let installPrompt = null;
const installButton = document.querySelector("#icons #install");
const disableInAppInstallPrompt = () => {
    installPrompt = null;
    installButton.setAttribute("hidden", "");
};

window.addEventListener("beforeinstallprompt", e => {
    e.preventDefault();
    installPrompt = e;
    installButton.removeAttribute("hidden");
});

installButton.addEventListener("click", async e => {
    e.preventDefault();
    if (!installPrompt) return;
    await installPrompt.prompt();
    disableInAppInstallPrompt();
});

window.addEventListener("appinstalled", () => {
    disableInAppInstallPrompt();
});

window.zappr.copyInfo = () => {
    document.querySelector(".modal .technical-info a").innerText = locale["errorCopied"];
    document.querySelector(".modal .technical-info a").classList.add("copied");
    setTimeout(() => {
        document.querySelector(".modal .technical-info a").innerText = locale["errorCopyInfo"];
        document.querySelector(".modal .technical-info a").classList.remove("copied");
    }, 2500);
    let range = document.createRange();
    range.selectNode(document.querySelector(".modal .code"));
    window.getSelection().removeAllRanges();
    window.getSelection().addRange(range);
    navigator.clipboard.writeText(document.querySelector(".modal .code").innerText);
};

let searchUpdateLastCallTime = 0;
let searchUpdateTimeoutID = null;

document.querySelector("#search-input input").addEventListener("input", e => {
    const search = new DOMParser().parseFromString(e.target.value.toLowerCase(), "text/html").documentElement.innerText.trim();
    const cssSafeSearch = typeof CSS !== "undefined" && CSS.escape ? CSS.escape(search) : search.replaceAll('"', '\\"');
    const now = Date.now();
    const elapsed = now - searchUpdateLastCallTime;
    const wait = Math.max(0, 500 - elapsed);

    clearTimeout(searchUpdateTimeoutID);

    searchUpdateTimeoutID = setTimeout(() => {
        if (search) {
            const elements = zappr.channels.filter(channel => (channel.name && channel.name.toLowerCase().includes(search)) || (channel.hbbtv && channel.hbbtv.filter(subchannel => subchannel.name && subchannel.name.toLowerCase().includes(search)).length > 0) || channel.categorySeparator);
            document.querySelector("#search-results").style.display = "block";
            document.querySelector("#channels").style.display = "none";
            document.querySelector("#search-results").innerHTML = elements.map(el => generateChannelHTML(el)).join("");
            document.querySelectorAll("#search-results .channel, #search-results .hbbtv-enabler").forEach(el => el.addEventListener("click", channelOnClick));
            updateCurrentlyPlayingEPG();
            document.querySelector("#search").innerHTML = `#channels > .channel:not([data-lowercase-name*="${cssSafeSearch}"]), #channels > .hbbtv-container > .channel:not([data-lowercase-name*="${cssSafeSearch}"], :has(+ .hbbtv-enabler + .hbbtv-channels > .channel[data-lowercase-name*="${cssSafeSearch}"])), #channels > .hbbtv-container > .channel:not([data-lowercase-name*="${cssSafeSearch}"], :has(+ .hbbtv-enabler + .hbbtv-channels > .channel[data-lowercase-name*="${cssSafeSearch}"])) + .hbbtv-enabler, .hbbtv-mosaic:not([data-lowercase-name*="${cssSafeSearch}"], :has(+ .hbbtv-channels > .channel[data-lowercase-name*="${cssSafeSearch}"])), .channel:not([data-lowercase-name*="${cssSafeSearch}"]) + .hbbtv-enabler + .hbbtv-channels .channel:not([data-lowercase-name*="${cssSafeSearch}"]), .hbbtv-mosaic:not([data-lowercase-name*="${cssSafeSearch}"]) + .hbbtv-channels .channel:not([data-lowercase-name*="${cssSafeSearch}"]), .channel:not([data-lowercase-name*="${cssSafeSearch}"]) + .hbbtv-enabler + .hbbtv-channels .category, .hbbtv-mosaic:not([data-lowercase-name*="${cssSafeSearch}"]) + .hbbtv-channels .category {
        display: none;
    }
    .hbbtv-channels:has([data-lowercase-name*="${cssSafeSearch}"]) {
        height: var(--scroll-height);
        border-bottom: 2px #373737 solid;
    }
    .hbbtv-container:has(.hbbtv-channels [data-lowercase-name*="${cssSafeSearch}"]) > .channel + .hbbtv-enabler {
        height: 2.5rem;
        padding: 0.5rem 0 0.5rem 1rem;
        border-bottom: 2px #373737 solid;
    }
    .hbbtv-container:has(.hbbtv-channels [data-lowercase-name*="${cssSafeSearch}"]) .hbbtv-enabler-arrow {
        transform: rotate(90deg);
    }
    #channels-column .source-header {
        transform: translateY(calc(-2.25rem - 1px));
        user-select: none;
        pointer-events: none;
    }`;
        } else {
            document.querySelector("#search-results").style.display = "none";
            document.querySelector("#channels").style.display = "block";
            document.querySelector("#search").innerHTML = "";
            document.querySelector("#search-results").innerHTML = "";
        };
        searchUpdateLastCallTime = Date.now();
    }, wait);
});
document.querySelector("#search-icon").addEventListener("click", () => {
    if (!document.querySelector("#channels-column").classList.contains("search-visible")) document.querySelector("#search-input input").focus();
    document.querySelector("#channels-column").classList.toggle("search-visible");
});

const updateCurrentlyPlayingEPG = async () => {
    const channelEls = Array.from(document.querySelectorAll(".channel[data-epg-source]"));
    for (const currentChannel of channelEls) {
        const epgSource = currentChannel.dataset.epgSource;
        const epgID = currentChannel.dataset.epgId;
        if (window.zappr.epg && window.zappr.epg[epgSource] && window.zappr.epg[epgSource][epgID]) {
            const now = Date.now();
            const nowOnAir = window.zappr.epg[epgSource][epgID].filter(entry => entry.startTime.unix <= now && entry.endTime.unix >= now)[0];
            if (nowOnAir) {
                currentChannel.classList.remove("epg-disabled");
                currentChannel.querySelector(".channel-program").innerHTML = `${nowOnAir.name}${nowOnAir.season ? ` <b>S${nowOnAir.season}</b>` : " "}${nowOnAir.episode ? `<b>E${nowOnAir.episode}</b>` : ""}`;
    
                currentChannel.querySelector(".channel-program-start-time").innerText = DateTime.fromMillis(nowOnAir.startTime.unix).toFormat("HH:mm");
                currentChannel.querySelector(".channel-program-end-time").innerText = DateTime.fromMillis(nowOnAir.endTime.unix).toFormat("HH:mm");
    
                const progressPercentage = ((now - nowOnAir.startTime.unix) / (nowOnAir.endTime.unix - nowOnAir.startTime.unix)) * 100;
                currentChannel.querySelector(".channel-program-progress").style.width = `${progressPercentage}%`;

                if (document.querySelector(`#epg[data-epg-source="${epgSource}"][data-epg-id="${epgID}"] .epg-item-container.on-air`) != null) document.querySelector(`#epg[data-epg-source="${epgSource}"][data-epg-id="${epgID}"] .epg-item-container.on-air`).classList.remove("on-air");
                if (document.querySelector(`#epg[data-epg-source="${epgSource}"][data-epg-id="${epgID}"] .epg-item-container[data-start-time="${nowOnAir.startTime.unix}"]`) != null) document.querySelector(`#epg[data-epg-source="${epgSource}"][data-epg-id="${epgID}"] .epg-item-container[data-start-time="${nowOnAir.startTime.unix}"]`).classList.add("on-air");
            } else currentChannel.classList.add("epg-disabled");
        } else currentChannel.classList.add("epg-disabled");
    };
    if (channelEls.length > 0) {
        await updateRestartablePrograms();
    }
};

if (new URLSearchParams(location.search).get("lcn") != null) {
    player.volume(0);
    selectChannel(new URLSearchParams(location.search).get("lcn"));
};

loadEPGForCountry(selectedCountry);

if (countries[selectedCountry]?.hasEpg || countries[selectedCountry]?.hasIptvEpg) {
    setTimeout(() => document.querySelector(".toast-notification-container").classList.add("visible"), 1000);
}
setInterval(async () => {
    await loadEPGForCountry(selectedCountry);
}, 3600000);

document.querySelector("#epg-exit").addEventListener("click", () => {
    document.querySelector("#channels-column").classList.remove("epg-visible");
    document.querySelector("#channels-column").classList.remove("epg-expanded");
});
document.querySelector("#epg-resize").addEventListener("click", () => document.querySelector("#channels-column").classList.toggle("epg-expanded"));
document.querySelector("#epg-next-day").addEventListener("click", () => {
    const active = document.querySelector(".epg-items.active");
    const next = active.nextElementSibling;

    active.animate({
        left: "-100%"
    }, {
        duration: 750, fill: "forwards", easing: "ease"
    });
    if (next != null) {
        if (next.nextElementSibling === null) document.querySelector("#epg-date").classList.add("last-day");
            else document.querySelector("#epg-date").classList.remove("last-day");
        if (next.previousElementSibling && next.previousElementSibling.id === "epg-header") document.querySelector("#epg-date").classList.add("first-day");
            else document.querySelector("#epg-date").classList.remove("first-day");

        next.animate({
            left: "0"
        }, {
            duration: 750, fill: "forwards", easing: "ease"
        });
        next.classList.add("active");
        active.classList.remove("active");
        document.querySelector("#epg-date span").animate({
            transform: "translateX(-25%)", opacity: 0
        }, {
            duration: 500, fill: "forwards", easing: "ease"
        });
        setTimeout(() => {
            document.querySelector("#epg-date span").innerText = DateTime.fromFormat(next.dataset.date, "yyyy-MM-dd").setLocale(language).toLocaleString(DateTime.DATE_FULL);
            document.querySelector("#epg-date span").animate([
                { transform: "translateX(25%)", opacity: 0 },
                { transform: "translateX(0)", opacity: 1 }
            ],
            {
                duration: 500, fill: "forwards", easing: "ease"
            });
        }, 250);
    };
});
document.querySelector("#epg-previous-day").addEventListener("click", () => {
    const active = document.querySelector(".epg-items.active");
    const prev = active.previousElementSibling;

    active.animate({
        left: "100%"
    }, {
        duration: 750, fill: "forwards", easing: "ease"
    });
    if (prev != null) {
        if (prev.nextElementSibling === null) document.querySelector("#epg-date").classList.add("last-day");
            else document.querySelector("#epg-date").classList.remove("last-day");
        if (prev.previousElementSibling && prev.previousElementSibling.id === "epg-header") document.querySelector("#epg-date").classList.add("first-day");
            else document.querySelector("#epg-date").classList.remove("first-day");

        prev.animate({
            left: "0"
        }, {
            duration: 750, fill: "forwards", easing: "ease"
        });
        active.classList.remove("active");
        prev.classList.add("active");
        document.querySelector("#epg-date span").animate({
            transform: "translateX(25%)", opacity: 0
        }, {
            duration: 500, fill: "forwards", easing: "ease"
        });
        setTimeout(() => {
            document.querySelector("#epg-date span").innerText = DateTime.fromFormat(prev.dataset.date, "yyyy-MM-dd").setLocale(language).toLocaleString(DateTime.DATE_FULL);
            document.querySelector("#epg-date span").animate([
                { transform: "translateX(-25%)", opacity: 0 },
                { transform: "translateX(0%)", opacity: 1 }
            ],
            {
                duration: 500, fill: "forwards", easing: "ease"
            });
        }, 250);
    };
});

if (window.self !== window.top && document.referrer && (new URL(document.referrer).hostname.endsWith("kritere.com") || new URL(document.referrer).hostname.endsWith("musicletter.it"))) {
    document.body.innerHTML = `<div id="block-message"><h2>Questo sito sta incorporando RebornZappr, un sito gratuito per guardare la TV online, coprendone il nome e generando introiti tramite la pubblicità.</h2><a href="${window.location.origin}" class="button primary" target="_blank">Clicca qui per aprire RebornZappr a schermo intero senza pubblicità.</a></div>`;
    window.addEventListener("click", () => window.open(window.location.origin, "_blank"));
};