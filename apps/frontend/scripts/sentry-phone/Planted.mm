// For check-sentry-phone.mjs only (#534): see Planted.swift.
#include <stdexcept>

extern "C" void planted_cpp(const char *message) { throw std::runtime_error(message); }
