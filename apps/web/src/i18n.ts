import { textSettings } from "@vidya/shared";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

export { errorText, localName, number, when } from "@vidya/shared";

const KEY = "language";

void i18n.use(initReactI18next).init({ ...textSettings, lng: localStorage.getItem(KEY) ?? "en" });
document.documentElement.lang = i18n.language;

export function setLanguage(l: string) {
  localStorage.setItem(KEY, l);
  document.documentElement.lang = l;
  void i18n.changeLanguage(l);
}
