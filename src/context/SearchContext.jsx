import { createContext, useContext, useState, useCallback, useMemo, useRef } from "react";

const SearchContext = createContext();

export const useSearch = () => {
  const context = useContext(SearchContext);
  if (!context) {
    throw new Error("useSearch must be used within a SearchProvider");
  }
  return context;
};

export const SearchProvider = ({ children }) => {
  const [isOpen, setIsOpen] = useState(false);
  const [searchContext, setSearchContext] = useState("global");
  const [registryVersion, setRegistryVersion] = useState(0);
  const isOpenRef = useRef(false);
  const registryMutationRef = useRef(0);
  const registryRef = useRef({
    library: [],
    settings: [],
    index: [],
    commands: [],
  });

  const registerSearchable = useCallback((type, items) => {
    const normalized = Array.isArray(items) ? items : [items];
    if (normalized.length === 0 && (registryRef.current[type]?.length || 0) === 0) {
      return;
    }
    registryRef.current[type] = normalized;
    registryMutationRef.current += 1;
    // Avoid re-rendering MenuBar and other useSearch consumers while the palette is closed.
    if (isOpenRef.current) {
      setRegistryVersion(registryMutationRef.current);
    }
  }, []);

  const unregisterSearchable = useCallback(type => {
    if (!registryRef.current[type] || registryRef.current[type].length === 0) {
      return;
    }
    registryRef.current[type] = [];
    registryMutationRef.current += 1;
    if (isOpenRef.current) {
      setRegistryVersion(registryMutationRef.current);
    }
  }, []);

  const getSearchableItems = useCallback(
    (context = "global") => {
      if (context === "library") {
        return registryRef.current.library;
      } else if (context === "settings") {
        return registryRef.current.settings;
      } else if (context === "index") {
        return registryRef.current.index;
      } else if (context === "commands") {
        return registryRef.current.commands;
      } else {
        return [
          ...registryRef.current.commands,
          ...registryRef.current.library,
          ...registryRef.current.settings,
          ...registryRef.current.index,
        ];
      }
    },
    [registryVersion]
  );

  const openSearch = useCallback((context = "global") => {
    isOpenRef.current = true;
    setSearchContext(context);
    setIsOpen(true);
    setRegistryVersion(registryMutationRef.current);
  }, []);

  const closeSearch = useCallback(() => {
    isOpenRef.current = false;
    setIsOpen(false);
  }, []);

  const value = useMemo(
    () => ({
      isOpen,
      searchContext,
      openSearch,
      closeSearch,
      registerSearchable,
      unregisterSearchable,
      getSearchableItems,
    }),
    [
      isOpen,
      searchContext,
      openSearch,
      closeSearch,
      registerSearchable,
      unregisterSearchable,
      getSearchableItems,
    ]
  );

  return <SearchContext.Provider value={value}>{children}</SearchContext.Provider>;
};
