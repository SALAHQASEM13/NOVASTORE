"use client";

import { useSyncExternalStore } from "react";
import { countryOptions, localizedCountryOptions } from "@/lib/countries";

const localizedOptions = localizedCountryOptions();
const subscribe = () => () => {};
const getClientSnapshot = () => localizedOptions;
const getServerSnapshot = () => countryOptions;

export function useCountryOptions() {
  return useSyncExternalStore(subscribe, getClientSnapshot, getServerSnapshot);
}
