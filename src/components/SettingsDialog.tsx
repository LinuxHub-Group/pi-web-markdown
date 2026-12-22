import { useEffect, useRef, useState } from "react";
import { useI18n } from "@/hooks/useI18n";
import { useTheme } from "@/hooks/useTheme";
import { THEME_OPTIONS } from "@/lib/theme";
import {
  CHAT_CONTENT_WIDTH_DEFAULT,
  CHAT_CONTENT_WIDTH_MAX,
  CHAT_CONTENT_WIDTH_MIN,
  CHAT_CONTENT_FONT_SIZE_DEFAULT,
  CHAT_CONTENT_FONT_SIZE_MAX,
  CHAT_CONTENT_FONT_SIZE_MIN,
  useChatAppearance,
} from "@/hooks/useChatAppearance";
import { ConfigButton } from "./SettingsUi";
import { FontSettings } from "./FontSettings";
import { SettingsSectionIcon } from "./SettingsSectionIcon";
import { label } from "@/lib/ui-labels";

function ResetIcon() {
  return (
    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M3 12a9 9 0 1 0 9-9 9.75 9.75 0 0 0-6.74 2.74L3 8M3 3v5h5" />
    </svg>
  );
}

/**
 * pi-web's Settings dialog stripped to its first page (General): appearance
 * (themes), typography (UI/mono fonts, body font size, content width) and
 * language. Agent-specific sections (chat, notices, sidebar, push, account)
 * have no meaning in a reader and are left out.
 */
export function SettingsDialog({ onClose }: { onClose: () => void }) {
  const { locale, setLocale, supportedLocales, t } = useI18n();
  const { preference: themePreference, setThemePreference } = useTheme();
  const { width, setWidth, fontSize, setFontSize } = useChatAppearance();
  const backdropPressRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") onClose();
    };
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [onClose]);

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={t("settings.title")}
      onPointerDown={(event) => { backdropPressRef.current = event.target === event.currentTarget; }}
      onPointerCancel={() => { backdropPressRef.current = false; }}
      onClick={(event) => {
        const pressedBackdrop = backdropPressRef.current;
        backdropPressRef.current = false;
        if (pressedBackdrop && event.target === event.currentTarget) onClose();
      }}
      className="settings-dialog-backdrop motion-open-backdrop"
    >
      <div className="settings-dialog-surface motion-open-dialog">
        <div className="settings-dialog-header">
          <strong className="settings-dialog-title">{t("settings.title")}</strong>
          <nav aria-label={t("settings.title")} className="settings-section-tabs">
            <button type="button" className="settings-section-tab" aria-current="page">
              <SettingsSectionIcon section="general" />
              <span>{t("settings.general")}</span>
            </button>
          </nav>
          <button
            type="button"
            onClick={onClose}
            title={t("i18n.close")}
            aria-label={t("i18n.close")}
            className="config-close-button settings-dialog-close"
          >
            ×
          </button>
        </div>

        <main className="settings-dialog-main">
          <div className="settings-section-host">
            <div className="settings-general">
              <section className="settings-general-section">
                <h3 className="settings-general-heading">{t("settings.appearance")}</h3>
                <div role="radiogroup" aria-label={t("settings.appearance")} className="settings-theme-options">
                  {THEME_OPTIONS.map((option) => {
                    const selected = themePreference === option.id;
                    return (
                      <label
                        key={option.id}
                        className="settings-theme-option"
                        data-system={option.id === "auto" || undefined}
                        data-wide={option.id === "contrast-light" || option.id === "contrast-dark" || option.id === "zenburn" || undefined}
                      >
                        <input
                          type="radio"
                          name="theme"
                          value={option.id}
                          checked={selected}
                          onChange={() => setThemePreference(option.id)}
                          className="sr-only"
                        />
                        {/* A data-theme span paints with that theme's own variables. */}
                        {option.id === "auto" ? (
                          <span className="settings-theme-swatch settings-theme-system" aria-hidden="true">
                            <span data-theme="light" className="settings-theme-chip" />
                            <span data-theme="dark" className="settings-theme-chip" />
                            <span className="settings-theme-system-name">{t(option.label)}</span>
                          </span>
                        ) : (
                          <span className="settings-theme-swatch" aria-hidden="true">
                            <span data-theme={option.id} className="settings-theme-fill">
                              <span className="settings-theme-name">{t(option.label)}</span>
                            </span>
                          </span>
                        )}
                        <span className="sr-only">{t(option.label)}</span>
                      </label>
                    );
                  })}
                </div>
              </section>

              <section className="settings-general-section">
                <h3 className="settings-general-heading">{t("settings.typography")}</h3>
                <p id="settings-typography-description" className="settings-general-description">{t("settings.fontDescription")}</p>
                <div className="settings-chat-options">
                  <FontSettings />
                  <div className="settings-chat-option settings-chat-range-option">
                    <div className="settings-chat-range-header">
                      <label htmlFor="settings-chat-content-font-size">{label(locale, "md.bodyFontSize")}</label>
                      <output htmlFor="settings-chat-content-font-size">{fontSize}px</output>
                      <ConfigButton
                        variant="ghost"
                        size="small"
                        className="settings-chat-reset"
                        title={label(locale, "md.resetBodyFontSize")}
                        aria-label={label(locale, "md.resetBodyFontSize")}
                        disabled={fontSize === CHAT_CONTENT_FONT_SIZE_DEFAULT}
                        onClick={() => setFontSize(CHAT_CONTENT_FONT_SIZE_DEFAULT)}
                      >
                        <ResetIcon />
                      </ConfigButton>
                    </div>
                    <input
                      id="settings-chat-content-font-size"
                      type="range"
                      min={CHAT_CONTENT_FONT_SIZE_MIN}
                      max={CHAT_CONTENT_FONT_SIZE_MAX}
                      step={1}
                      value={fontSize}
                      onChange={(event) => setFontSize(Number(event.target.value))}
                    />
                  </div>
                  <div className="settings-chat-option settings-chat-range-option">
                    <div className="settings-chat-range-header">
                      <label htmlFor="settings-chat-content-width">{label(locale, "md.contentWidth")}</label>
                      <output htmlFor="settings-chat-content-width">{width}px</output>
                      <ConfigButton
                        variant="ghost"
                        size="small"
                        className="settings-chat-reset"
                        title={label(locale, "md.resetContentWidth")}
                        aria-label={label(locale, "md.resetContentWidth")}
                        disabled={width === CHAT_CONTENT_WIDTH_DEFAULT}
                        onClick={() => setWidth(CHAT_CONTENT_WIDTH_DEFAULT)}
                      >
                        <ResetIcon />
                      </ConfigButton>
                    </div>
                    <input
                      id="settings-chat-content-width"
                      type="range"
                      min={CHAT_CONTENT_WIDTH_MIN}
                      max={CHAT_CONTENT_WIDTH_MAX}
                      step={10}
                      value={width}
                      onChange={(event) => setWidth(Number(event.target.value))}
                    />
                  </div>
                </div>
              </section>

              <section className="settings-general-section">
                <h3 className="settings-general-heading">{t("common.language")}</h3>
                <div role="radiogroup" aria-label={t("common.language")} className="settings-language-options">
                  {supportedLocales.map((plugin) => {
                    const selected = locale === plugin.id;
                    return (
                      <button
                        key={plugin.id}
                        type="button"
                        role="radio"
                        aria-checked={selected}
                        onClick={() => setLocale(plugin.id as typeof locale)}
                        className="settings-language-option"
                      >
                        <span className="settings-language-radio">
                          {selected && <span className="settings-language-radio-dot" />}
                        </span>
                        <span className="settings-language-label">{plugin.label}</span>
                        <span className="settings-language-code">{plugin.id}</span>
                      </button>
                    );
                  })}
                </div>
              </section>
            </div>
          </div>
        </main>
      </div>
    </div>
  );
}
