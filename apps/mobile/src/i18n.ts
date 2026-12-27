import { textSettings } from "@vidya/shared";
import * as SecureStore from "expo-secure-store";
import i18n from "i18next";
import { initReactI18next } from "react-i18next";

const KEY = "language";
void i18n.use(initReactI18next).init({ ...textSettings, lng: SecureStore.getItem(KEY) ?? "en" });

export function setLanguage(l: string) {
  SecureStore.setItem(KEY, l);
  void i18n.changeLanguage(l);
}
