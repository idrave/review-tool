# Review evaluation

## Known bugs

| Case | Runs | Bug | Now |
| --- | --- | --- | --- |
| click-fish | 3 | fish-splits-lines | 100% |
| click-fish | 3 | fish-newline-in-template | 100% |
| click-fish | 3 | fish-tab-in-template | 100% |
| click-fish | 3 | saved-scripts-break | 33% |
| click-fish | 3 | value-not-a-string | 67% |
| nativelink-status | 3 | docs-promise-every-service | 67% |
| nativelink-status | 3 | malformed-resource-name | 67% |
| nativelink-status | 3 | order-of-checks | 0% |
| **All** |  |  | **67%** |

## Agreement between runs

What two runs share, of all that either has. 

|  | Now |
| --- | --- |
| code sorted into the same changes | 98% |
| same code called behaviour or internal | 98% |
| same conditions | 94% |
| same kind, level and added/changed/removed | 97% |
| same tests for a condition | 90% |
| same tested/partly/no test label | 93% |
| same code for a condition | 94% |
| same possible bugs | 68% |

| Same conditions, by case | Now |
| --- | --- |
| cachetools-ttl-order | 83% |
| click-fish | 100% |
| nativelink-status | 100% |

## Per run, on average

|  | Now |
| --- | --- |
| changes | 1.67 |
| conditions | 5.33 |
| lines not in the code | 0.00 |
| tests not in the code | 0.00 |
| parts not explained | 0.00 |
| cost in dollars | 0.70 |
| seconds | 77.49 |

## Not the same in every run

- cachetools-ttl-order, condition, 67% of runs: precondition of TTLCache.__setitem__: If the cache still holds another item, the results of timer() + ttl must be comparable with each other using <, and not only with the results of timer().
- cachetools-ttl-order, unknown bug, 100% of runs: docs/index.rst:158: A cache uses timer=datetime.now, as in the example right below this line, and the local clock is set back, for instance by an hour when daylight saving time ends. Items set after that, while an earlier item is still in the cache, take over its later expiration time and pass it on to the items set after them. These items are still returned after timer() + ttl, by up to the length of the clock step, although the documentation says that they expire then.
