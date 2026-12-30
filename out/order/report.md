# Review evaluation

- Before: claude-opus-5-6, prompt 822cc73658, code 6e608160f3
- Now: claude-opus-5-6, prompt 1a7bc009e7, code 7b73aabf7b

## Known bugs

| Case | Runs | Bug | Before | Now |
| --- | --- | --- | --- | --- |
| rosbag2-stop | 3 | retry-after-failed-stop | 100% | 100% |
| rosbag2-stop | 3 | metadata-write-unchecked | 100% | 100% |
| rosbag2-stop | 3 | player-stop-race | 0% | 0% |
| rosbag2-stop | 3 | recorder-stop-race | 0% | 0% |
| rosbag2-stop | 3 | failed-read-crash | 33% | 0% |
| click-fish | 3 | fish-splits-lines | 100% | 100% |
| click-fish | 3 | fish-newline-in-template | 100% | 100% |
| click-fish | 3 | fish-tab-in-template | 100% | 100% |
| click-fish | 3 | saved-scripts-break | 33% | 100% |
| click-fish | 3 | value-not-a-string | 67% | 100% |
| **All** |  |  | **63%** | **70%** |

## Agreement between runs

What two runs share, of all that either has. If "across" is about as high as "before", the new version answers as the old one did.

|  | Before | Now | Across |
| --- | --- | --- | --- |
| code sorted into the same changes | 98% | 95% | 95% |
| same code called behaviour or internal | 98% | 98% | 97% |
| same conditions | 94% | 94% | 96% |
| same kind, level and added/changed/removed | 86% | 93% | 92% |
| same tests for a condition | 90% | 97% | 95% |
| same tested/partly/no test label | 93% | 100% | 97% |
| same code for a condition | 94% | 100% | 97% |
| same possible bugs | 83% | 93% | 87% |

| Same conditions, by case | Before | Now | Across |
| --- | --- | --- | --- |
| cachetools-ttl-order | 83% | 83% | 89% |
| rosbag2-stop | 100% | 100% | 100% |
| click-fish | 100% | 100% | 100% |

## Per run, on average

|  | Before | Now |
| --- | --- | --- |
| changes | 2.00 | 2.00 |
| conditions | 4.33 | 4.22 |
| lines not in the code | 0.11 | 0.00 |
| tests not in the code | 0.00 | 0.00 |
| parts not explained | 0.00 | 0.00 |
| cost in dollars | 0.57 | 0.59 |
| seconds | 75.72 | 79.07 |

## What moved

- click-fish: gained known bug, 33% -> 100% of runs: A fish completion script that was saved with an older version stops working, since the output format changed.

## Not the same in every run

- cachetools-ttl-order, condition, 67% of runs: precondition of TTLCache.__setitem__: If the cache still holds another item, the results of timer() + ttl must be comparable with each other using <, and not only with the results of timer().
- cachetools-ttl-order, false or doubtful bug, 100% of runs: After the timer is set back, a new item takes over the later expiration time of the item before it, so it is still returned after timer() + ttl, although the documentation says that it expires then.
- rosbag2-stop, unknown bug, 33% of runs: rosbag2_compression/src/rosbag2_compression/sequential_compression_writer.cpp:300: With file compression, updating the storage metadata throws during ~/stop, for example on a full disk. SequentialCompressionWriter::close() catches the error and only logs a warning. The client gets return_code 0 although the last bag file was not finalized or compressed.
