"use client";

import React, { useState, createContext, useContext, ReactNode } from "react";

type Language = "en" | "ta";
type DictionaryNode = Record<string, unknown>;

interface LanguageContextType {
  language: Language;
  setLanguage: (lang: Language) => void;
  t: (key: string) => string;
}

const LanguageContext = createContext<LanguageContextType | undefined>(undefined);

export const LanguageProvider = ({
  children,
  dictionary,
  lang,
}: {
  children: ReactNode;
  dictionary: DictionaryNode;
  lang: Language;
}) => {
  const [language, setLanguage] = useState<Language>(lang);

  const t = (key: string): string => {
    const keys = key.split(".");
    let value: unknown = dictionary;

    for (const k of keys) {
      if (value && typeof value === "object" && k in (value as DictionaryNode)) {
        value = (value as DictionaryNode)[k];
      } else {
        for (const category of Object.values(dictionary)) {
          if (category && typeof category === "object" && key in (category as DictionaryNode)) {
            const match = (category as DictionaryNode)[key];
            if (typeof match === "string") return match;
          }
        }
        return key;
      }
    }

    return typeof value === "string" ? value : key;
  };

  return (
    <LanguageContext.Provider value={{ language, setLanguage, t }}>
      {children}
    </LanguageContext.Provider>
  );
};

export const useLanguage = () => {
  const context = useContext(LanguageContext);
  if (context === undefined) {
    throw new Error("useLanguage must be used within a LanguageProvider");
  }
  return context;
};
