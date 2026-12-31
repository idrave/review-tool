# Review evaluation

- Now: claude-opus-5-6, prompt 822cc73658, code 6e608160f3

## Known bugs

| Case | Runs | Bug | Now |
| --- | --- | --- | --- |
| click-fish | 3 | fish-splits-lines | 100% |
| click-fish | 3 | fish-newline-in-template | 100% |
| click-fish | 3 | fish-tab-in-template | 100% |
| click-fish | 3 | saved-scripts-break | 33% |
| click-fish | 3 | value-not-a-string | 67% |
| fmt-range | 3 | move-only-iterator | 100% |
| fmt-range | 3 | temporary-item | 100% |
| nativelink-status | 3 | docs-promise-every-service | 67% |
| nativelink-status | 3 | malformed-resource-name | 67% |
| nativelink-status | 3 | order-of-checks | 0% |
| rclcpp-capacity | 3 | no-lock | 100% |
| rclcpp-capacity | 3 | zero-when-disabled | 100% |
| rclcpp-capacity | 3 | zero-without-subscription | 100% |
| rclcpp-get-parameters | 3 | mixed-values | 100% |
| ripgrep-empty-matcher | 3 | empty-matcher-root | 100% |
| ros2_control-overruns | 3 | params-race | 0% |
| ros2_control-overruns | 3 | log-wrong-in-simulation | 100% |
| rosbag2-stop | 3 | retry-after-failed-stop | 100% |
| rosbag2-stop | 3 | metadata-write-unchecked | 100% |
| rosbag2-stop | 3 | player-stop-race | 0% |
| rosbag2-stop | 3 | recorder-stop-race | 0% |
| rosbag2-stop | 3 | failed-read-crash | 33% |
| sambacc-cluster-level | 3 | error-vnn-zero | 33% |
| tonic-tls | 3 | tls-overwritten | 100% |
| tonic-tls | 3 | enabled-roots-drops-settings | 100% |
| tonic-tls | 3 | ipv6-refused | 67% |
| **All** |  |  | **72%** |

## Agreement between runs

What two runs share, of all that either has. 

|  | Now |
| --- | --- |
| code sorted into the same changes | 96% |
| same code called behaviour or internal | 98% |
| same conditions | 86% |
| same kind, level and added/changed/removed | 95% |
| same tests for a condition | 97% |
| same tested/partly/no test label | 96% |
| same code for a condition | 97% |
| same possible bugs | 78% |

| Same conditions, by case | Now |
| --- | --- |
| cachetools-ttl-order | 72% |
| click-fish | 100% |
| fmt-range | 83% |
| nativelink-status | 100% |
| rclcpp-capacity | 90% |
| rclcpp-get-parameters | 33% |
| ripgrep-empty-matcher | 100% |
| ros2_control-overruns | 89% |
| rosbag2-stop | 81% |
| sambacc-cluster-level | 95% |
| tonic-tls | 100% |

## Per run, on average

|  | Now |
| --- | --- |
| changes | 1.67 |
| conditions | 5.70 |
| lines not in the code | 0.06 |
| tests not in the code | 0.00 |
| parts not explained | 1.18 |
| cost in dollars | 0.59 |
| seconds | 73.61 |

## Not the same in every run

- cachetools-ttl-order, condition, 67% of runs: precondition of TTLCache.__setitem__: If the cache still holds another item, the results of timer() + ttl must be comparable with each other using <, and not only with the results of timer().
- cachetools-ttl-order, condition, 33% of runs: invariant of TTLCache: No item in the cache expires before another item in it that was set earlier, even if the timer has gone backwards.
- cachetools-ttl-order, false or doubtful bug, 100% of runs: After the timer is set back, a new item takes over the later expiration time of the item before it, so it is still returned after timer() + ttl, although the documentation says that it expires then.
- fmt-range, condition, 33% of runs: postcondition of range_formatter: If the range's iterator yields rvalue references, as std::move_iterator does, format() passes them on as rvalues, so an element formatter that takes its value by value moves from the range's elements.
- rclcpp-capacity, condition, 67% of runs: postcondition of PublisherBase::lowest_available_ipm_capacity: It returns 0 if intra-process communication is disabled for the publisher or no intra-process subscription matches it, the same value as when a matched buffer is full.
- rclcpp-capacity, condition, 33% of runs: postcondition of PublisherBase::lowest_available_ipm_capacity: If intra-process communication is disabled for the publisher, or it has no matching intra-process subscriptions, it returns the maximum value of size_t, as its documentation says.
- rclcpp-get-parameters, condition, 67% of runs: postcondition of service <node>/get_parameters (rcl_interfaces/srv/GetParameters), offered by every node with parameter services: If a requested parameter is declared but has no value, the reply still holds one value per requested name, in request order and all read at one moment, with type PARAMETER_NOT_SET for each one without a value; only an undeclared name, on a node that does not allow undeclared parameters, leaves the reply empty.
- rclcpp-get-parameters, condition, 33% of runs: precondition of service <node>/get_parameters (GetParameters), offered by every node with parameter services: Every requested name must be declared, unless the node allows undeclared parameters; it no longer needs to have a value.
- rclcpp-get-parameters, condition, 33% of runs: postcondition of service <node>/get_parameters (GetParameters), offered by every node with parameter services: If some requested parameters are declared but have no value yet, the reply still has one value per requested name, in request order: type PARAMETER_NOT_SET for those, and the current value for each of the others.
- ros2_control-overruns, condition, 33% of runs: postcondition of startup log of ros2_control_node: At startup the node logs whether overrun handling is enabled or disabled.
- ros2_control-overruns, false or doubtful bug, 67% of runs: With overruns.print_warnings off, the "Overrun detected!" message of the main loop is still printed.
- rosbag2-stop, condition, 67% of runs: postcondition of service ~/stop of the recorder node: If finalizing the bag fails, the reply has return_code 1 and the failure's message in error_string; no more messages are recorded, but the recorder still counts as recording, so Record is refused until another Stop succeeds.
- rosbag2-stop, condition, 33% of runs: postcondition of service ~/stop of the recorder node: If stopping a running recording fails, the reply has return_code 1 and the text of the error in error_string.
- sambacc-cluster-level, condition, 33% of runs: precondition of rpcs SambaControl.GetActiveClusterLevel, GetClusterLevelDetails and GetClusterLevelFeatures: The client must have read access, which a server started with serve() gives to every client that can connect, also when it is read-only.
